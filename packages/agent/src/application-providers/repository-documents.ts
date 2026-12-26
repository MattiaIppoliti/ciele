/** What counts as documentation in a code repository, and how it is read. */

const DOCUMENT = /(?:\.(?:md|markdown|mdx|txt|rst|adoc|asciidoc)|(?:^|\/)readme)$/i;
/** Text files that instruct a tool, not a reader. */
const TOOL_FILE = /(?:^|\/)(?:[^/]*requirements[^/]*|constraints[^/]*|cmakelists|robots)\.txt$/i;
/** Dependencies, generated output, and every hidden directory (tool configuration, templates). */
const SKIPPED_DIRECTORY =
  /(?:^|\/)(?:\.[^/]*|node_modules|bower_components|vendor|third[_-]party|site-packages|venv|pods|__pycache__|dist|_build|coverage)\//i;

/** `path` ends with a slash. */
export const isSkippedDirectory = (path: string) => SKIPPED_DIRECTORY.test(path);

export const isRepositoryDocument = (path: string) =>
  DOCUMENT.test(path) && !TOOL_FILE.test(path) && !SKIPPED_DIRECTORY.test(path);

export function readRepositoryDocument(path: string, raw: string) {
  let text = raw.replace(/^\uFEFF/, "");
  let title = "";
  let draft = false;
  const matter = /\.(?:md|markdown|mdx)$/i.test(path)
    ? /^---[ \t]*\r?\n(?=[\w-]+[ \t]*:)([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(text)
    : null;
  if (matter) {
    text = text.slice(matter[0].length);
    title = /^title[ \t]*:[ \t]*(["']?)(.+?)\1[ \t]*\r?$/m.exec(matter[1])?.[2] ?? "";
    draft = /^(?:draft[ \t]*:[ \t]*true|published[ \t]*:[ \t]*false)[ \t]*\r?$/im.test(matter[1]);
  }
  text = text.trim();
  if (!title && /\.(?:md|markdown|mdx|adoc|asciidoc)$/i.test(path)) {
    // A comment inside a code block looks like a heading. `=` is AsciiDoc's.
    const [opening] = text.split(/^(?:```|~~~|----)/m, 1);
    title = /^[#=][ \t]+(.+?)[ \t#=]*\r?$/m.exec(opening)?.[1] ?? "";
  }
  title = title.replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1").trim();
  return { title: title.slice(0, 300) || path, text, draft };
}
