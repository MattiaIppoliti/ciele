/**
 * Ciele embeddable widget (floater button + chat iframe).
 *
 * <script src="https://YOUR-APP/widget.js"
 *         data-assistant="ASSISTANT_ID"
 *         data-collection="COLLECTION_ID"   (optional context hint)
 *         data-color="#0a0a0a"              (optional override)
 *         data-position="right|left"        (optional override)
 *         data-mode="card|drawer"           (optional; card = floating
 *                                            rounded panel, drawer = flush
 *                                            full-height side panel)
 *         data-theme="light|dark|system"    (optional; default: follow host)
 *         async></script>
 *
 * Theme: without data-theme the widget follows the embedding page's theme
 * (host <html> class="dark"/data-theme, else the OS preference) and tracks
 * later toggles live. Set data-theme to pin one.
 */
(function () {
  var script = document.currentScript;
  if (!script) return;
  var assistantId = script.getAttribute("data-assistant");
  if (!assistantId) return;
  var base = new URL(script.src).origin;
  var collection = script.getAttribute("data-collection") || "";

  // Warm the connection to the app origin right away, DNS + TLS are done
  // by the time the config fetch and the chat iframe need them.
  var preconnect = document.createElement("link");
  preconnect.rel = "preconnect";
  preconnect.href = base;
  document.head.appendChild(preconnect);

  var state = { open: false, fullscreen: false };
  var color = script.getAttribute("data-color") || "#0a0a0a";
  var position = script.getAttribute("data-position") || "right";
  var mode = script.getAttribute("data-mode") === "drawer" ? "drawer" : "card";

  // Published Style section values (launcher geometry, icons, window size).
  // Defaults mirror apps/web/src/lib/widget-style.ts; the config fetch below
  // overwrites them with whatever the org published.
  var st = {
    size: 56,
    radius: 100, // px, capped at half the size (100 on 56 = circle)
    padBottom: 24,
    padRight: 24,
    corner: position === "left" ? "bottom-left" : "bottom-right",
    showOnMobile: true,
    focusRing: "",
    launcherIcon: "",
    closeIconUrl: "",
    winW: 380,
    winH: 640,
    corners: "", // empty = rounded card, square flush drawer
  };
  // Mirrors WINDOW_CORNER_RADIUS in apps/web/src/lib/widget-style.ts.
  var CORNER_RADIUS = { square: 0, rounded: 16, "extra-rounded": 28 };
  // The gap a rounded drawer leaves around itself, so all four corners show.
  var DRAWER_GAP = 8;
  function horizSide() {
    return st.corner.indexOf("left") !== -1 ? "left" : "right";
  }
  function vertSide() {
    return st.corner.indexOf("top") === 0 ? "top" : "bottom";
  }

  // Match the embedding page's light/dark theme. The chat iframe is a separate
  // origin and can't read the host's theme, so we detect it here and forward
  // it: initially via the `?theme=` param, and on later host toggles via a
  // postMessage the widget listens for. `data-theme="light|dark|system"` on the
  // script pins it; otherwise we sniff the host <html> (class="dark" or
  // data-theme, used by Tailwind/next-themes and most theme toggles), falling
  // back to the OS preference.
  var themeAttr = script.getAttribute("data-theme");
  function detectTheme() {
    if (themeAttr) return themeAttr;
    var root = document.documentElement;
    if (root.classList.contains("dark")) return "dark";
    if (root.classList.contains("light")) return "light";
    var dataTheme = root.getAttribute("data-theme");
    if (dataTheme === "dark" || dataTheme === "light") return dataTheme;
    return window.matchMedia("(prefers-color-scheme: dark)").matches
      ? "dark"
      : "light";
  }
  // The color the iframe chrome shows before the chat's own background paints,
  // dark when the host is dark so there's no white flash on a dark page.
  function frameBackground() {
    return detectTheme() === "dark" ? "#121212" : "#f5f5f5";
  }

  var button = document.createElement("button");
  var frame = document.createElement("iframe");
  var src = base + "/widget/" + encodeURIComponent(assistantId);
  // launcher=1 tells the chat it is inside this floater: the iframe is warmed on
  // idle, long before the visitor opens it, so "chat opens" is an event only this
  // script can report (see the ciele:open message below).
  var srcTheme = detectTheme();
  var query = "?launcher=1&theme=" + encodeURIComponent(srcTheme);
  if (collection) query += "&c=" + encodeURIComponent(collection);
  // The page the visitor is on. The chat is a cross-origin iframe, so its own
  // referer describes us, not the host page. URL Flow Conditions (and the
  // Inbox's Launch URL) need the host to say. Capped like the server does.
  var pageUrl = String(window.location.href).slice(0, 500);
  query += "&u=" + encodeURIComponent(pageUrl);
  src += query;
  frame.title = "Chat assistant";
  frame.allow = "clipboard-write; microphone";

  // The chat iframe is the whole app: don't make every host-page view pay
  // for it up front. It loads when the browser is idle after the host page
  // finishes (so it never competes with the page's own load), and
  // immediately on hover/focus of the launcher (intent = warm it now).
  var frameLoaded = false;
  function warmFrame() {
    if (frameLoaded || !frame.isConnected) return;
    frameLoaded = true;
    frame.src = src;
  }
  function warmWhenIdle() {
    if ("requestIdleCallback" in window) {
      requestIdleCallback(warmFrame, { timeout: 4000 });
    } else {
      setTimeout(warmFrame, 2500);
    }
  }
  if (document.readyState === "complete") {
    warmWhenIdle();
  } else {
    window.addEventListener("load", warmWhenIdle, { once: true });
  }

  // Every frame geometry is written with the SAME properties, the launcher-side
  // inset pair plus width/height, so card ↔ drawer ↔ full screen is one
  // animatable set instead of three different layouts (the old code mixed
  // bottom/right with inset:0, which cannot tween). An iframe is a replaced
  // element, so its size must be width/height: stretching it between opposite
  // insets does not work (auto falls back to the intrinsic 300×150).
  // EASE overshoots slightly (easeOutBack) for the bouncy expand/contract; the
  // frame is position:fixed, so an overshoot past the viewport adds no scrollbar.
  var EASE = "cubic-bezier(.34,1.42,.64,1)";
  var FRAME_TRANSITION =
    "transition:width .42s " + EASE + ",height .42s " + EASE +
    ",bottom .42s " + EASE + ",top .42s " + EASE +
    ",right .42s " + EASE + ",left .42s " + EASE +
    ",border-radius .28s ease;";
  function frameTransition() {
    // Honour the visitor's reduced-motion preference, snap instead of bounce.
    return window.matchMedia("(prefers-reduced-motion: reduce)").matches
      ? ""
      : FRAME_TRANSITION;
  }

  function applyStyles() {
    var horiz = horizSide();
    var vert = vertSide();
    var radius = Math.min(st.radius, st.size / 2);
    // The Style section's Mobile toggle: launcher hidden on small screens.
    var mobileHidden = !st.showOnMobile && window.innerWidth < 768;
    button.style.cssText =
      "position:fixed;" + vert + ":" + st.padBottom + "px;" +
      horiz + ":" + st.padRight + "px;" +
      "z-index:2147483000;width:" + st.size + "px;height:" + st.size + "px;" +
      "border-radius:" + radius + "px;border:none;" +
      "cursor:pointer;box-shadow:0 4px 16px rgba(0,0,0,.25);background:" + color +
      ";color:#fff;display:" + (mobileHidden ? "none" : "flex") +
      ";align-items:center;justify-content:center;transition:transform .15s;";
    var bg = frameBackground();
    var display = "display:" + (state.open && !mobileHidden ? "block" : "none") + ";";
    // The frame keeps ONE anchor (the launcher's own corner) in every state, so
    // only width/height and that corner's offsets ever change.
    var anchor = horiz + ":";
    var size;
    var offset;
    var chrome;
    if (state.fullscreen) {
      // The chat asked to go full screen (its header's ⋯ menu): cover the
      // whole viewport regardless of mode until it posts ciele:restore.
      size = "width:100vw;height:100vh;";
      offset = vert + ":0;" + anchor + "0;";
      chrome = "border-radius:0;box-shadow:none;";
    } else if (mode === "drawer") {
      // Full-height side panel (like a docs "Ask AI" drawer). Flush and square,
      // unless the published style rounds it: then it floats off the edges. On
      // a phone it fills the screen, where there is nothing to round against.
      var drawerRadius = window.innerWidth < 640 ? 0 : CORNER_RADIUS[st.corners] || 0;
      if (drawerRadius) {
        size =
          "box-sizing:border-box;width:min(400px,calc(100vw - " + 2 * DRAWER_GAP + "px));" +
          "height:calc(100vh - " + 2 * DRAWER_GAP + "px);";
        offset = "bottom:" + DRAWER_GAP + "px;" + anchor + DRAWER_GAP + "px;";
        chrome =
          "border-radius:" + drawerRadius + "px;box-shadow:0 8px 40px rgba(0,0,0,.28);" +
          "border:1px solid rgba(128,128,128,.25);";
      } else {
        size = "width:min(400px,100vw);height:100vh;";
        offset = "bottom:0;" + anchor + "0;";
        chrome = "border-radius:0;box-shadow:0 8px 40px rgba(0,0,0,.28);" +
          (horiz === "left"
            ? "border-right:1px solid rgba(0,0,0,.12);"
            : "border-left:1px solid rgba(0,0,0,.12);");
      }
    } else {
      // Floating rounded card above (or below, for a top corner) the launcher,
      // sized by the published window size and capped to the viewport.
      var clearance = st.padBottom + st.size + 12;
      size =
        "width:min(" + st.winW + "px,calc(100vw - 48px));" +
        "height:min(" + st.winH + "px,calc(100vh - " + (clearance + 28) + "px));";
      offset = vert + ":" + clearance + "px;" + anchor + st.padRight + "px;";
      var cardRadius = st.corners ? CORNER_RADIUS[st.corners] : CORNER_RADIUS.rounded;
      chrome = "border-radius:" + cardRadius + "px;box-shadow:0 8px 40px rgba(0,0,0,.28);";
    }
    frame.style.cssText =
      "position:fixed;z-index:2147483000;border:none;" +
      size + offset + chrome + frameTransition() +
      "background:" + bg + ";" + display;
  }
  window.addEventListener("resize", applyStyles);

  // Whether the chat in the frame listens. It says so itself (`ciele:ready`,
  // below), because no event of the frame does: `load` fires for the empty
  // about:blank the browser puts there first, and for the page before its code
  // has started. Nothing is posted into the frame until then.
  var frameReady = false;
  function postToFrame(message) {
    // No window once the host page, or the config below, took the frame away.
    if (frame.contentWindow) frame.contentWindow.postMessage(message, "*");
  }

  // Forward later host theme changes (a light/dark toggle on the embedding
  // page) to the already-loaded iframe, its src can't be re-read, so the
  // widget applies `ciele:theme` messages live. Only meaningful when the host
  // hasn't pinned a theme via data-theme.
  var lastTheme = srcTheme;
  function postTheme() {
    postToFrame({ type: "ciele:theme", theme: lastTheme });
  }
  function syncTheme() {
    var theme = detectTheme();
    if (theme === lastTheme) return;
    lastTheme = theme;
    applyStyles(); // refresh the pre-paint frame background
    if (frameReady) postTheme();
  }
  if (!themeAttr) {
    var themeObserver = new MutationObserver(syncTheme);
    themeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["class", "data-theme"],
    });
    var themeMedia = window.matchMedia("(prefers-color-scheme: dark)");
    if (themeMedia.addEventListener) {
      themeMedia.addEventListener("change", syncTheme);
    } else if (themeMedia.addListener) {
      themeMedia.addListener(syncTheme); // Safari < 14
    }
  }

  var chatIcon =
    '<svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>';
  var closeIcon =
    '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>';

  // A published custom icon is a base64 data: URL (built by FileReader in the
  // Style editor, so it never contains a quote); scaled to half the launcher.
  function customIcon(url) {
    var px = Math.round(st.size / 2);
    return (
      '<img src="' + url.replace(/"/g, "") + '" alt="" style="width:' +
      px + "px;height:" + px + 'px;object-fit:contain;pointer-events:none;"/>'
    );
  }

  function render() {
    button.innerHTML = state.open
      ? (st.closeIconUrl ? customIcon(st.closeIconUrl) : closeIcon)
      : (st.launcherIcon ? customIcon(st.launcherIcon) : chatIcon);
    button.setAttribute("aria-label", state.open ? "Close chat" : "Open chat");
    button.setAttribute("aria-expanded", String(state.open));
    button.appendChild(dot); // innerHTML above replaces the button's children
    renderDot();
    applyStyles();
  }

  // Proactive triggers (#541, #542). The chat can't see the host page, not when
  // it loaded, not its URL, so this script reports those events and the chat asks
  // the server what, if anything, answers them. Which listeners are armed comes
  // from the published config below: an assistant with no proactive flows costs
  // this page nothing.
  //
  // Everything is posted into the frame, which can only hear it once its own
  // listener is mounted, so what happens before that is kept, with the address
  // it happened on, and delivered when the frame says it is ready.
  var pendingTriggers = [];
  function reportTrigger(trigger, elapsedSeconds) {
    var report = {
      type: "ciele:trigger",
      trigger: trigger,
      url: location.href,
      elapsedSeconds: elapsedSeconds,
    };
    if (frameReady) {
      postToFrame(report);
    } else {
      pendingTriggers.push(report);
      warmFrame(); // a proactive event is a reason to load the frame now
    }
  }
  function onFrameReady() {
    frameReady = true;
    // The page may have changed theme since the frame's address was written.
    if (lastTheme !== srcTheme) postTheme();
    var queued = pendingTriggers;
    pendingTriggers = [];
    for (var i = 0; i < queued.length; i++) postToFrame(queued[i]);
  }

  // "Time on page": one timer per configured threshold, restarted whenever the
  // host page changes. An SPA route change is a new page, and the visitor has not
  // lingered on it yet, so a dwell nudge must not inherit the previous page's
  // clock. History is patched rather than polled: pushState fires no event.
  var dwellTimers = [];
  var dwellThresholds = [];
  function armDwellTimers() {
    for (var i = 0; i < dwellTimers.length; i++) clearTimeout(dwellTimers[i]);
    dwellTimers = [];
    for (var j = 0; j < dwellThresholds.length; j++) {
      (function (seconds) {
        dwellTimers.push(
          setTimeout(function () {
            reportTrigger("time_on_page", seconds);
          }, seconds * 1000)
        );
      })(dwellThresholds[j]);
    }
  }
  function watchPageChanges() {
    var lastUrl = location.href;
    function onNavigate() {
      if (location.href === lastUrl) return;
      lastUrl = location.href;
      armDwellTimers();
    }
    window.addEventListener("popstate", onNavigate);
    window.addEventListener("hashchange", onNavigate);
    var pushState = history.pushState;
    var replaceState = history.replaceState;
    history.pushState = function () {
      pushState.apply(history, arguments);
      onNavigate();
    };
    history.replaceState = function () {
      replaceState.apply(history, arguments);
      onNavigate();
    };
  }
  function reportOpen() {
    reportTrigger("chat_open");
  }

  // Unread dot: a nudge that arrives while the chat is closed must be noticeable
  // without the page grabbing the visitor's attention.
  var unread = false;
  var dot = document.createElement("span");
  function renderDot() {
    dot.style.cssText =
      "position:absolute;top:2px;right:2px;width:12px;height:12px;border-radius:50%;" +
      "background:#ef4444;border:2px solid #fff;display:" +
      (unread && !state.open ? "block" : "none") +
      ";";
  }

  button.addEventListener("click", function () {
    warmFrame(); // touch devices skip hover, make sure the frame loads
    state.open = !state.open;
    if (state.open) unread = false; // opening is reading it
    render();
    if (state.open) {
      // The frame precedes the launcher in the page, so without this the next
      // Tab would leave the widget instead of entering the chat.
      frame.focus();
      reportOpen();
    }
  });
  button.addEventListener("mouseenter", function () {
    warmFrame();
    button.style.transform = "scale(1.06)";
  });
  button.addEventListener("focus", function () {
    warmFrame();
    // The Style section's focus ring, keyboard focus only.
    if (st.focusRing && button.matches(":focus-visible")) {
      button.style.outline = "3px solid " + st.focusRing;
      button.style.outlineOffset = "2px";
    }
  });
  button.addEventListener("blur", function () {
    button.style.outline = "";
    button.style.outlineOffset = "";
  });
  button.addEventListener("mouseleave", function () {
    button.style.transform = "scale(1)";
  });
  window.addEventListener("message", function (event) {
    if (event.data === "ciele:ready") {
      // Only this launcher's own frame: a page may hold two of them.
      if (frame.contentWindow && event.source === frame.contentWindow) onFrameReady();
    } else if (event.data === "ciele:close" || event.data === "agent-hub:close") {
      // Read before render() hides the frame. Focus elsewhere on the host page
      // is the visitor's own and stays where it is.
      var hadFocus = document.activeElement === frame;
      state.open = false;
      state.fullscreen = false;
      render();
      if (hadFocus) button.focus();
    } else if (event.data === "ciele:fullscreen") {
      state.fullscreen = true;
      render();
    } else if (event.data === "ciele:restore") {
      state.fullscreen = false;
      render();
    } else if (event.data === "ciele:unread") {
      // The chat received a proactive nudge; badge the launcher if it's closed.
      unread = true;
      render();
    }
  });

  // Pull published style (launcher color/position/enabled) from the config.
  fetch(base + "/api/widget/" + encodeURIComponent(assistantId) + "/config")
    .then(function (r) {
      if (r.status === 403) {
        // This website is not in the Assistant's allowed domains (Publish). The
        // chat frame is refused here too, so the launcher would open nothing:
        // take both off the page and tell whoever reads the console why.
        button.remove();
        frame.remove();
        if (window.console && console.warn) {
          console.warn(
            "Ciele: " + location.hostname + " is not in the allowed domains of this Assistant, " +
              "so the Widget does not load here. Add the host name in Publish, then publish again."
          );
        }
        return null;
      }
      return r.ok ? r.json() : null;
    })
    .then(function (config) {
      if (!config) return;
      if (config.chatLauncherEnabled === false) {
        button.remove();
        frame.remove();
        return;
      }
      var cs = config.style || {};
      if (!script.getAttribute("data-color")) {
        // The Buttons color is the launcher's; brandColor is its fallback.
        color = cs.buttonColor || cs.brandColor || color;
      }
      if (!script.getAttribute("data-position")) {
        // The four-corner pick wins over the legacy left/right position.
        if (cs.corner) st.corner = cs.corner;
        else if (cs.position === "left") st.corner = "bottom-left";
      }
      function num(value, fallback, min, max) {
        return typeof value === "number" && isFinite(value)
          ? Math.min(max, Math.max(min, Math.round(value)))
          : fallback;
      }
      st.size = num(cs.buttonSize, st.size, 32, 120);
      st.radius = num(cs.buttonRadius, st.radius, 0, 100);
      st.padBottom = num(cs.paddingBottom, st.padBottom, 0, 200);
      st.padRight = num(cs.paddingRight, st.padRight, 0, 200);
      st.winW = num(cs.windowWidth, st.winW, 280, 800);
      st.winH = num(cs.windowHeight, st.winH, 320, 1200);
      if (CORNER_RADIUS.hasOwnProperty(cs.windowCorners)) st.corners = cs.windowCorners;
      if (cs.showOnMobile === false) st.showOnMobile = false;
      if (typeof cs.focusRingColor === "string") st.focusRing = cs.focusRingColor;
      // Only data: URLs render, anything else in the config is ignored.
      if (typeof cs.launcherIcon === "string" && cs.launcherIcon.indexOf("data:image/") === 0) {
        st.launcherIcon = cs.launcherIcon;
      }
      if (typeof cs.closeIcon === "string" && cs.closeIcon.indexOf("data:image/") === 0) {
        st.closeIconUrl = cs.closeIcon;
      }
      if (!st.focusRing) st.focusRing = color;
      render();
      // Arm only the triggers this assistant actually has flows for. Page load
      // is reported once the host page has finished loading, so proactivity
      // never competes with the page's own work.
      var armed = config.proactiveTriggers || [];
      if (armed.indexOf("page_load") !== -1) {
        if (document.readyState === "complete") {
          reportTrigger("page_load");
        } else {
          window.addEventListener(
            "load",
            function () {
              reportTrigger("page_load");
            },
            { once: true }
          );
        }
      }
      if (armed.indexOf("time_on_page") !== -1) {
        dwellThresholds = config.proactiveDwellSeconds || [];
        armDwellTimers();
        watchPageChanges();
      }
    })
    .catch(function () {});

  render();
  document.body.appendChild(frame);
  document.body.appendChild(button);
})();
