import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { readAloud, spoken, useAloud } from "@/features/work/aloud";
import { Markdown, pieces } from "@/features/work/Markdown";

beforeEach(() => vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} })));
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const TEXT = `## Plan

First **this**, then that.
Still the same paragraph.

- one

- two

  \`\`\`py
  a = 1

  b = 2
  \`\`\`

  more of two
3. not two

After the list.

\`\`\`\`md
\`\`\`
not the end

\`\`\`

still code
\`\`\`\`

| a | b |
| - | - |
| 1 | 2 |

> quoted

> quoted again

1. first

2. second

**Bold** begins this one.

* star

Last words`;

describe("a long answer", () => {
  it("reads the same in parts as it does whole", () => {
    const parts = pieces(TEXT);
    expect(parts.join("")).toBe(TEXT);
    expect(parts.length).toBeGreaterThan(6);
    const html = (text: string) => {
      const { container } = render(<Markdown text={text} />);
      return container.innerHTML.replace(/>\s+</g, "><");
    };
    // A link that is explained at the end keeps a text whole, and shows as nothing itself.
    const whole = html(`${TEXT}\n\n[x]: https://example.com`);
    expect(html(TEXT)).toBe(whole);
  });

  it("only its last part changes while it is written", () => {
    for (let end = 1; end < TEXT.length; end += 1) {
      const now = pieces(TEXT.slice(0, end));
      const next = pieces(TEXT.slice(0, end + 1));
      expect(next.slice(0, now.length - 1)).toEqual(now.slice(0, -1));
    }
  });

  it("stays whole when a link is explained further down", () => {
    expect(pieces("See [the plan][p].\n\nMore.\n\n[p]: https://example.com")).toHaveLength(1);
  });
});

describe("a text read aloud", () => {
  it("has no marks and no code in it", () => {
    expect(spoken("## The **total**\n\n- one `helper()`\n- [two](https://x.y)\n\n```py\na = 1\n```\n\n| a | b |\n|---|---|\n| 1 | 2 |"))
      .toEqual(["The total", "one helper()", "two", "a , b", "1 , 2"]);
  });

  it("is read in parts, and stops with a second click", () => {
    const spoke: { text: string; onend?: () => void }[] = [];
    vi.stubGlobal("SpeechSynthesisUtterance", class { constructor(readonly text: string) {} });
    vi.stubGlobal("speechSynthesis", { cancel: () => { spoke.length = 0; }, speak: (part: never) => spoke.push(part) });
    readAloud("t", "One.\n\n---\n\nTwo.");
    expect(spoke.map((part) => part.text)).toEqual(["One.", "Two."]);
    expect(useAloud.getState().reading).toBe("t");
    readAloud("t", "One.");
    expect([spoke.length, useAloud.getState().reading]).toEqual([0, null]);
    readAloud("t", "One.");
    spoke[0].onend!();
    expect(useAloud.getState().reading).toBeNull();
  });
});
