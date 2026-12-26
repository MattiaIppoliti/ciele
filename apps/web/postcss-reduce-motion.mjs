/**
 * Repeats every `prefers-reduced-motion` rule under the console's own Reduce
 * motion switch (`<html data-motion="reduce">`), so one written for the device
 * setting, by hand or as a Tailwind `motion-reduce:` utility, answers both.
 *
 *   @media (…: reduce) { X }         kept, plus a copy of X scoped to the switch
 *   @media (…: no-preference) { X }  X also needs the switch to be off
 *
 * Runs after Tailwind. `:where()` keeps each selector's specificity.
 */
const REDUCE = /\(\s*prefers-reduced-motion\s*:\s*reduce\s*\)/;
const SAFE = /\(\s*prefers-reduced-motion\s*:\s*no-preference\s*\)/;
const ON = '[data-motion="reduce"]';
const OFF = `:not(${ON})`;

function scopeSelector(selector, state) {
  // A view transition lives on <html> itself and has no descendants.
  if (selector.startsWith("::view-transition")) return `html${state}${selector}`;
  if (/^(html|:root)(?![\w-])/.test(selector)) return selector.replace(/^(html|:root)/, `$1:where(${state})`);
  return `:where(html${state}) ${selector}`;
}

function scopeRules(container, state) {
  for (const node of [...(container.nodes ?? [])]) {
    if (node.type === "rule") node.selectors = node.selectors.map((selector) => scopeSelector(selector.trim(), state));
    else if (node.type === "atrule" && !/keyframes$/.test(node.name)) scopeRules(node, state);
  }
}

/** The rest of a compound query, or null when motion was all it asked. */
function without(params, query) {
  const rest = params.replace(query, "").replace(/\band\s+and\b/g, "and").replace(/^\s*and\s+|\s+and\s*$/g, "").trim();
  return rest || null;
}

/** Scope a block to the switch: its own rules, or the rule it is nested in. */
function scope(block, parentRule, state, { rule }) {
  if (!parentRule) return scopeRules(block, state);
  const wrapper = rule({ selector: `:where(html${state}) &` });
  wrapper.append(block.nodes);
  block.append(wrapper);
}

export default function reduceMotion() {
  return {
    postcssPlugin: "ciele-reduce-motion",
    OnceExit(root, helpers) {
      const blocks = [];
      root.walkAtRules("media", (media) => {
        if (REDUCE.test(media.params) || SAFE.test(media.params)) blocks.push(media);
      });
      for (const media of blocks) {
        const nestedIn = media.parent?.type === "rule" || insideRule(media);
        if (SAFE.test(media.params)) {
          scope(media, nestedIn, OFF, helpers);
          continue;
        }
        const copy = media.clone();
        scope(copy, nestedIn, ON, helpers);
        const rest = without(media.params, REDUCE);
        if (rest) {
          copy.params = rest;
          media.after(copy);
        } else media.after(copy.nodes);
      }
    },
  };
}
reduceMotion.postcss = true;

function insideRule(node) {
  for (let parent = node.parent; parent; parent = parent.parent) if (parent.type === "rule") return true;
  return false;
}
