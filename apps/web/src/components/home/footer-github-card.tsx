"use client";

import dynamic from "next/dynamic";
import { useState } from "react";
import styles from "./footer-github-card.module.css";
import { FOOTER_GITHUB_PROFILE, type FooterGithubProfile } from "@/lib/marketing/github-profile";
import { nothing } from "@/lib/optional-part";

/* The card opens on hover at the bottom of the page, so its code is fetched by
   the first hover and not by every visit. */
const FooterGithubPopup = dynamic(
  () => import("./footer-github-popup").then((m) => m.FooterGithubPopup).catch(nothing),
  { ssr: false },
);

export function FooterGithubCard() {
  return FOOTER_GITHUB_PROFILE ? <GithubProfileCard profile={FOOTER_GITHUB_PROFILE} /> : null;
}

function GithubProfileCard({ profile }: { profile: FooterGithubProfile }) {
  const [open, setOpen] = useState(false);
  const [wanted, setWanted] = useState(false);

  function show() {
    setWanted(true);
    setOpen(true);
  }

  return (
    <div className={styles.root}
      onPointerEnter={(event) => { if (event.pointerType === "mouse") show(); }}
      onPointerLeave={(event) => { if (!event.currentTarget.contains(document.activeElement)) setOpen(false); }}
      onFocus={show}
      onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false); }}
      onKeyDown={(event) => { if (event.key === "Escape") { event.stopPropagation(); setOpen(false); } }}
    >
      <span>Follow me on </span>
      <a className="press-text underline underline-offset-4 hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-4"
        href={`https://github.com/${profile.username}`} target="_blank" rel="noopener noreferrer">GitHub</a>
      {wanted && <FooterGithubPopup profile={profile} open={open} />}
    </div>
  );
}
