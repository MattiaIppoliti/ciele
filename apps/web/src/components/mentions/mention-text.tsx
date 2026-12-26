import { splitMentionTokens } from "@agent-hub/core";

/** A stored body: text as written, each mention a chip under the Member's current name. */
export function MentionText({ body, nameOf }: { body: string; nameOf: (id: string) => string | null }) {
  return (
    <p className="mt-0.5 text-sm leading-relaxed break-words whitespace-pre-wrap">
      {splitMentionTokens(body).map((segment, i) =>
        segment.kind === "text" ? (
          <span key={i}>{segment.text}</span>
        ) : (
          <span key={i} className="bg-tone-blue text-tone-blue-ink rounded px-1 font-medium" data-member={segment.memberId}>
            @{nameOf(segment.memberId) ?? segment.name}
          </span>
        )
      )}
    </p>
  );
}
