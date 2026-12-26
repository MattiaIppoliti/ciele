import { readFileSync, readdirSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  discardChangesRequest,
  guardLeave,
  guardNavigation,
  leavingHref,
  registerNavigationGuard,
  warnBeforeUnload,
} from "./use-unsaved-changes";

describe("warnBeforeUnload", () => {
  it("makes the browser prompt until it is released", () => {
    const target = new EventTarget();
    const unload = () => {
      const event = new Event("beforeunload", { cancelable: true });
      target.dispatchEvent(event);
      return event.defaultPrevented;
    };
    const release = warnBeforeUnload(target);
    expect(unload()).toBe(true);
    release();
    expect(unload()).toBe(false);
  });
});

describe("discardChangesRequest", () => {
  it("words every form's confirm the same way and leaves on confirm", () => {
    const go = vi.fn();
    const request = discardChangesRequest("The edits to this channel are not saved yet.", go);
    expect(request).toMatchObject({
      title: "Discard your changes?",
      description: "The edits to this channel are not saved yet.",
      confirmLabel: "Discard changes",
    });
    void request.onConfirm();
    expect(go).toHaveBeenCalledOnce();
  });

  it("has a description of its own when the form gives none", () => {
    expect(discardChangesRequest(undefined, () => {}).description).toBe(
      "Your edits are not saved yet.",
    );
  });
});

describe("leavingHref", () => {
  const here = { origin: "https://ciele.app", pathname: "/assistants/a1/general" };
  const plain = {
    button: 0,
    metaKey: false,
    ctrlKey: false,
    shiftKey: false,
    altKey: false,
    defaultPrevented: false,
  };
  const link = (href: string, extra: { target?: string; download?: boolean } = {}) => ({
    href: new URL(href, here.origin).href,
    target: extra.target ?? "",
    hasAttribute: (name: string) => name === "download" && extra.download === true,
  });

  it("holds a plain click on an in-app link that leaves the page", () => {
    expect(leavingHref(plain, link("/inbox"), here)).toBe("/inbox");
    expect(leavingHref(plain, link("/assistants/a1/style?tab=colors#top"), here)).toBe(
      "/assistants/a1/style?tab=colors#top",
    );
  });

  it("leaves a link that stays on the page alone", () => {
    expect(leavingHref(plain, link("/assistants/a1/general?panel=preview"), here)).toBeNull();
    expect(leavingHref(plain, link("/assistants/a1/general#messaging"), here)).toBeNull();
  });

  it("leaves a new tab, a download, another site and an API route to the browser", () => {
    expect(leavingHref({ ...plain, metaKey: true }, link("/inbox"), here)).toBeNull();
    expect(leavingHref({ ...plain, ctrlKey: true }, link("/inbox"), here)).toBeNull();
    expect(leavingHref({ ...plain, button: 1 }, link("/inbox"), here)).toBeNull();
    expect(leavingHref(plain, link("/inbox", { target: "_blank" }), here)).toBeNull();
    expect(leavingHref(plain, link("/exports/1.csv", { download: true }), here)).toBeNull();
    expect(leavingHref(plain, link("https://docs.ciele.app/flows"), here)).toBeNull();
    expect(leavingHref(plain, link("/api/work-files/f1"), here)).toBeNull();
  });

  it("asks on the way into Settings and between its tabs, not for a row on the open one", () => {
    expect(leavingHref(plain, link("/settings/general"), here)).toBe("/settings/general");
    const inSettings = { origin: here.origin, pathname: "/settings/general" };
    expect(leavingHref(plain, link("/settings/members"), inSettings)).toBe("/settings/members");
    expect(leavingHref(plain, link("/settings/general#general.name"), inSettings)).toBeNull();
  });

  it("ignores a click with no link under it or one already handled", () => {
    expect(leavingHref(plain, null, here)).toBeNull();
    expect(leavingHref({ ...plain, defaultPrevented: true }, link("/inbox"), here)).toBeNull();
    // An SVG link's `href` is an object, not a URL string.
    expect(
      leavingHref(plain, { href: { baseVal: "/inbox" }, hasAttribute: () => false }, here),
    ).toBeNull();
  });
});

describe("guardNavigation", () => {
  beforeEach(() => {
    vi.stubGlobal("window", { location: { href: "https://ciele.app/assistants/a1/general", pathname: "/assistants/a1/general" } });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("goes straight away while no form with unsaved edits is on screen", () => {
    const go = vi.fn();
    guardNavigation("/inbox", go);
    expect(go).toHaveBeenCalledOnce();
  });

  it("asks the form with unsaved edits, and leaves only when it says so", () => {
    let held: (() => void) | null = null;
    const release = registerNavigationGuard((go) => {
      held = go;
    });
    const go = vi.fn();
    // The commands that open another page: New task, New project, New chat,
    // the Assistant a Duplicate made.
    guardNavigation("/tasks?new=task", go);
    expect(go).not.toHaveBeenCalled();
    held!();
    expect(go).toHaveBeenCalledOnce();

    release();
    guardNavigation("/projects?new=project", go);
    expect(go).toHaveBeenCalledTimes(2);
  });

  it("asks on the way into Settings, and not for a move within the page", () => {
    const guard = vi.fn();
    const release = registerNavigationGuard(guard);
    const go = vi.fn();
    guardNavigation("/settings/members", go);
    expect(guard).toHaveBeenCalledOnce();
    expect(go).not.toHaveBeenCalled();
    guardNavigation("/assistants/a1/general?panel=preview#messaging", go);
    expect(go).toHaveBeenCalledOnce();
    expect(guard).toHaveBeenCalledOnce();
    release();
  });

  it("asks the newest form when two have unsaved edits", () => {
    const page = vi.fn();
    const dialog = vi.fn();
    const releasePage = registerNavigationGuard(page);
    const releaseDialog = registerNavigationGuard(dialog);
    guardNavigation("/inbox", () => {});
    expect(dialog).toHaveBeenCalledOnce();
    expect(page).not.toHaveBeenCalled();
    releaseDialog();
    guardNavigation("/inbox", () => {});
    expect(page).toHaveBeenCalledOnce();
    releasePage();
  });
});

describe("guardLeave", () => {
  it("holds a way out that has no URL, such as switching Organization", () => {
    const go = vi.fn();
    guardLeave(go);
    expect(go).toHaveBeenCalledOnce();

    let held: (() => void) | null = null;
    const release = registerNavigationGuard((leave) => {
      held = leave;
    });
    guardLeave(go);
    expect(go).toHaveBeenCalledOnce();
    held!();
    expect(go).toHaveBeenCalledTimes(2);
    release();
  });
});

describe("which surfaces ask", () => {
  const components = new URL("../", import.meta.url).pathname;
  const read = (file: string) => readFileSync(`${components}${file}`, "utf8");
  const guards = (source: string) => /\buse(DiscardGuard|UnsavedChanges)\(/.test(source);
  /** Dialogs with a text field that close without asking, and why. */
  const EXEMPT = [
    "work/project-files.tsx", // Renames one file: the name is one line and shown in the list.
    "teammates/share-chat-dialog.tsx", // Its one field is the link, read only: there is nothing typed to lose.
  ];

  it("is every work and Teammates file with a dialog and a text field", () => {
    const silent = ["work", "teammates"].flatMap((folder) =>
      readdirSync(`${components}${folder}`).filter((file) => file.endsWith(".tsx")).map((file) => `${folder}/${file}`),
    ).filter((file) => {
      const source = read(file);
      return /<Dialog\b/.test(source) && /<(Input|Textarea)\b/.test(source) && !guards(source);
    });
    expect(silent).toEqual(EXEMPT);
  });

  it("is the Publish page too, whose allowed domains have a Save of their own", () => {
    expect(guards(read("assistant/publish-client.tsx"))).toBe(true);
  });
});
