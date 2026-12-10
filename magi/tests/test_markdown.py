"""DOM -> markdown recovery.

The chat UIs render the model's markdown into real elements. Reading them with
inner_text() throws the structure away, so the verdict arrives as a wall of
anonymous paragraphs. These tests pin the structure back down, running the real
serializer against a real DOM rather than asserting on a Python reimplementation
of it -- the whole point is that it behaves correctly in a browser.
"""

from __future__ import annotations

import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "backend"))

from magi.browser.markdown import DOM_TO_MARKDOWN_JS  # noqa: E402


@pytest.fixture(scope="module")
def page():
    pw = pytest.importorskip("playwright.sync_api")
    with pw.sync_playwright() as p:
        try:
            browser = p.chromium.launch()
        except Exception as exc:  # no browser binary installed
            pytest.skip(f"chromium unavailable: {exc}")
        pg = browser.new_page()
        yield pg
        browser.close()


def render(page, html: str) -> str:
    page.set_content(f"<div id='a'>{html}</div>")
    return page.eval_on_selector("#a", DOM_TO_MARKDOWN_JS).strip()


def test_headings_become_hashes(page):
    """A heading rendered as <h3> must not arrive as a bare line -- that is the
    exact bug that made every verdict render as flat prose."""
    assert render(page, "<h3>Define the target first</h3>") == "### Define the target first"
    # The level is kept: the console draws each level at its own size.
    assert render(page, "<h1>Top</h1>") == "# Top"
    assert render(page, "<h4>Sub</h4>") == "#### Sub"


def test_bullets_keep_their_markers(page):
    """One list is one block: bullets on consecutive lines, not split by blank
    lines into separate paragraphs."""
    out = render(page, "<ul><li>Index: SPY futures</li><li>Sector: ETF move</li></ul>")
    assert out == "- Index: SPY futures\n- Sector: ETF move"


def test_ordered_lists_are_numbered(page):
    out = render(page, "<ol><li>Load watchlist</li><li>Pull data</li></ol>")
    assert out == "1. Load watchlist\n2. Pull data"


def test_nested_list_is_indented_two_spaces(page):
    """Two spaces is one nesting step to the verdict parser."""
    out = render(page, "<ul><li>Outer<ul><li>Inner</li></ul></li></ul>")
    assert "- Outer" in out
    assert "  - Inner" in out


def test_emphasis_round_trips(page):
    out = render(page, "<p>Use <strong>ATR units</strong> and <em>not</em> <code>pct</code></p>")
    assert out == "Use **ATR units** and *not* `pct`"


def test_bold_label_bullet_survives(page):
    """`- **Label:** text` is the shape the frontend styles as a lead-in."""
    out = render(page, "<ul><li><strong>Sizing:</strong> flat fractional risk</li></ul>")
    assert out == "- **Sizing:** flat fractional risk"


def test_table_becomes_pipe_table(page):
    out = render(
        page,
        "<table><thead><tr><th>Option</th><th>Cost</th></tr></thead>"
        "<tbody><tr><td>A</td><td>Low</td></tr></tbody></table>",
    )
    assert out.splitlines() == [
        "| Option | Cost |",
        "| --- | --- |",
        "| A | Low |",
    ]


def test_paragraphs_are_blank_line_separated(page):
    out = render(page, "<p>First para.</p><p>Second para.</p>")
    assert out == "First para.\n\nSecond para."


def test_source_wrapping_is_collapsed(page):
    """Newlines and indentation in the HTML source are formatting, not content.
    Left in, the answer arrives pre-wrapped at the page source's width."""
    out = render(page, "<p>One sentence\n     continued here.</p>")
    assert out == "One sentence continued here."


def test_explicit_br_is_preserved(page):
    """Unlike source wrapping, a <br> is real intent."""
    out = render(page, "<p>Line one<br>Line two</p>")
    assert out == "Line one\nLine two"


def test_buttons_and_svg_are_dropped(page):
    """Copy affordances live inside the markdown container on several sites."""
    out = render(page, "<p>Answer.</p><button>Copy</button><svg><path/></svg>")
    assert out == "Answer."


def test_private_use_glyphs_are_dropped(page):
    """Claude's memory banner carries U+E027, which renders as tofu."""
    out = render(page, "<p>Recalled memories</p>")
    assert "" not in out


def test_nested_divs_do_not_merge_paragraphs(page):
    """Claude wraps blocks in divs; a naive walk glues them into one line."""
    out = render(page, "<div><div><p>One.</p></div><div><p>Two.</p></div></div>")
    assert out == "One.\n\nTwo."


def test_full_answer_shape(page):
    """End to end: the section keywords the parser buckets on must survive
    alongside the structure inside them."""
    out = render(
        page,
        "<p>ANSWER</p><p>Build it as a measurement system.</p>"
        "<h3>Define the target</h3><p>Pick one thing.</p>"
        "<ul><li>Gap %</li><li>ATR</li></ul>"
        "<p>NOTES</p><ul><li>Look-ahead bias is the risk.</li></ul>"
        "<p>CONFIDENCE</p><p>HIGH on the architecture.</p>",
    )
    lines = out.splitlines()
    assert "ANSWER" in lines
    assert "### Define the target" in lines
    assert "- Gap %" in lines
    assert "NOTES" in lines
    assert "CONFIDENCE" in lines


def test_table_inside_custom_elements_still_becomes_a_pipe_table(page):
    """Gemini is Angular and wraps its answer in custom elements.

    Those tags are in none of the block lists, so the walker fell through to
    para() and flattened everything inside -- the whole comparison table came
    back as "Metric / FeatureFirebase FirestoreCloudflare KV..." with no cell
    boundaries, and went into the synthesis prompt in that state.
    """
    out = render(page, """
      <model-response><message-content><response-element>
        <table>
          <tr><th>Metric</th><th>Firestore</th><th>KV</th></tr>
          <tr><td>Read latency</td><td>50-150ms</td><td>&lt;10ms</td></tr>
        </table>
      </response-element></message-content></model-response>
    """)
    assert "| Metric | Firestore | KV |" in out
    assert "| Read latency | 50-150ms | <10ms |" in out


def test_list_inside_custom_elements_keeps_its_bullets(page):
    out = render(page, """
      <model-response><message-content>
        <ul><li>First point</li><li>Second point</li></ul>
      </message-content></model-response>
    """)
    assert "- First point" in out
    assert "- Second point" in out


def test_a_plain_inline_wrapper_is_still_one_paragraph(page):
    """The recursion must not split ordinary prose.

    Only containers holding real structure are walked; an inline wrapper with
    no block inside it still collapses to a single paragraph, or every
    <span>-wrapped sentence would become its own line.
    """
    out = render(page, "<custom-wrap>Some <strong>bold</strong> prose here.</custom-wrap>")
    assert out == "Some **bold** prose here."


def test_links_strikethrough_and_checkboxes_survive(page):
    assert render(page, '<p><a href="https://openai.com">OpenAI</a></p>') == "[OpenAI](https://openai.com)"
    assert render(page, "<p><del>old</del></p>") == "~~old~~"
    out = render(page, '<ul><li><input type="checkbox" checked> done</li><li><input type="checkbox"> todo</li></ul>')
    assert out == "- [x] done\n- [ ] todo"


def test_text_shown_literally_stays_literal(page):
    """ChatGPT showed "*This is not italicized*"; MAGI rendered it in italics."""
    assert render(page, "<p>*not italic*</p>") == r"\*not italic\*"
    assert render(page, "<p># not a heading</p>") == r"\# not a heading"
    assert render(page, "<p>snake_case</p>") == "snake_case"
    # A numbered line that is not a list: escaped before the dot, which markdown
    # reads; "\1." (before the digit) showed its backslash (2026-11-09).
    assert render(page, "<p>1. Iran de-escalation</p>") == r"1\. Iran de-escalation"
    assert render(page, "<p>12) twelve</p>") == r"12\) twelve"


def test_unrendered_bold_pair_is_bold_not_escaped(page):
    """DeepSeek left "**Oil above $100:**" unbolded; escaped, it showed asterisks."""
    assert (render(page, "<ol><li>**Oil above $100:** Brent at $106+ *risk*</li></ol>")
            == r"1. **Oil above $100:** Brent at $106+ \*risk\*")
    assert render(page, "<p>a ** b ** c</p>") == r"a \*\* b \*\* c"


def test_code_label_is_the_language_not_a_line_of_code(page):
    html = ('<pre><div><div>Python</div><button>Copy</button></div>'
            '<div><code>print(1)</code></div></pre>')
    assert render(page, html) == "```python\nprint(1)\n```"


def test_math_is_kept_as_tex(page):
    html = ('<p>E: <span class="katex"><span class="katex-mathml"><math><semantics>'
            '<annotation encoding="application/x-tex">E = mc^2</annotation>'
            '</semantics></math></span><span class="katex-html">E=mc2</span></span></p>')
    assert render(page, html) == "E: $E = mc^2$"


def test_footnotes_keep_their_shape(page):
    html = ('<p>Claim.<sup><a href="#user-content-fn-1" data-footnote-ref="">1</a></sup></p>'
            '<section data-footnotes="" class="footnotes"><h2 class="sr-only">Footnotes</h2>'
            '<ol><li id="user-content-fn-1"><p>Source. <a href="#user-content-fnref-1" '
            'data-footnote-backref="">↩</a></p></li></ol></section>')
    assert render(page, html) == "Claim.[^1]\n\n[^1]: Source."


def test_chatgpt_math_is_read_from_its_source_attribute(page):
    """ChatGPT's KaTeX has no annotation; the TeX is on the wrapper."""
    html = ('<p><span role="math" data-math-source="E = mc^2"><span class="katex">'
            '<span class="katex-html">E=mc2</span></span></span></p>')
    assert render(page, html) == "$E = mc^2$"


def test_chatgpt_display_math_standing_alone(page):
    """Display math sits between blocks, not in a <p>; it arrived as "E=mc2"."""
    html = ('<h1>Display Math</h1><span role="math" data-math-source="E = mc^2" '
            'style="display: block;"><span class="katex-display"><span class="katex">'
            '<span class="katex-html">E=mc2</span></span></span></span><p>After.</p>')
    assert render(page, html) == "# Display Math\n\n$$\nE = mc^2\n$$\n\nAfter."


# ── Gemini: paragraphs inside a framework element (2026-10-01) ─────────────
# Two stored verdicts read "ANSWER Miranda is named after ... *The
# Tempest*.NOTES None.CONFIDENCE HIGH -- ..." on ONE line: a custom element
# holding nothing but <p>s was flattened as one paragraph, because the "is
# there structure inside?" test ignored <p>. Every plain-paragraph Gemini
# answer lost its paragraph breaks that way, verdicts included.

GEMINI_PARAS = (
    "<message-content><div class='markdown'>"
    "<p>ANSWER\nMiranda is named after the heroine of <em>The Tempest</em>.</p>"
    "<p>NOTES\nNone.</p>"
    "<p>CONFIDENCE\nHIGH -- one member, complete.</p>"
    "</div></message-content>"
)


def test_paragraphs_in_a_custom_element_stay_paragraphs(page):
    out = render(page, GEMINI_PARAS)
    assert out == ("ANSWER Miranda is named after the heroine of *The Tempest*.\n\n"
                   "NOTES None.\n\nCONFIDENCE HIGH -- one member, complete.")


def test_paragraphs_directly_in_a_custom_element(page):
    out = render(page, "<response-element><p>One.</p><p>Two.</p></response-element>")
    assert out == "One.\n\nTwo."


def test_a_div_wrapping_custom_paragraph_holders(page):
    out = render(page, "<div><x-chunk><p>One.</p></x-chunk><x-chunk><p>Two.</p></x-chunk></div>")
    assert out == "One.\n\nTwo."


def test_an_inline_custom_element_still_reads_inline(page):
    """No <p> inside: still one paragraph, not split at the element."""
    out = render(page, "<p>Use <x-tag>this</x-tag> word.</p>")
    assert out == "Use this word."


def test_gemini_real_answer_keeps_its_paragraphs(page):
    """The real thing, captured live 2026-10-01: Gemini's wrappers
    (structured-content-container > div > message-content > div.markdown)
    around four <p>s. Before the fix this came out as ONE line."""
    html = (Path(__file__).parent / "fixtures" / "units" / "gemini-answer-paragraphs.html").read_text(encoding="utf-8")
    page.set_content(f"<div id='a'>{html}</div>")
    out = page.eval_on_selector("#a", DOM_TO_MARKDOWN_JS).strip()
    paras = out.split("\n\n")
    assert len(paras) == 4, out[:300]
    assert paras[0].startswith("ANSWER The sky appears blue")
    assert paras[2] == "NOTES None."
    assert paras[3].startswith("CONFIDENCE HIGH - ")
    from magi.engine import session
    mem = session.answer_section(out)
    assert mem.startswith("The sky appears blue") and "NOTES" not in mem and "HIGH" not in mem


def test_chatgpt_code_block_without_pre_keeps_its_lines(page):
    """Captured 2026-10-08: ChatGPT's code block is now a
    <code class="whitespace-pre! block ..."> under a "Code" header, no <pre>.
    It arrived as "`alpha beta gamma`", so every edit block ChatGPT sent in
    Code Mode was unreadable."""
    from pathlib import Path
    html = (Path(__file__).parent / "fixtures" / "units" / "chatgpt-code-block.html").read_text(encoding="utf-8")
    md = render(page, html)
    assert "```\nalpha\nbeta\ngamma\n```" in md, md
    assert "Code" not in md.replace("```", ""), "the header is chrome, not content"


def test_preless_code_block_takes_its_language_from_the_header(page):
    html = ("<p>Here:</p><div><div>Python<button>Copy</button></div><div>"
            "<code class='whitespace-pre! block'>x = 1\ny = 2</code></div></div><p>Done.</p>")
    assert render(page, html) == "Here:\n\n```python\nx = 1\ny = 2\n```\n\nDone."


def test_inline_code_is_still_inline(page):
    assert render(page, "<p>Run <code>make test</code> first.</p>") == "Run `make test` first."


def test_deepseek_banner_outside_the_pre_is_not_a_paragraph(page):
    """2026-10-08: DeepSeek puts the language and Copy/Download in a banner
    BESIDE the <pre>. It arrived as a paragraph -- "text" above every code
    block, and in every commit message drafted from the reply."""
    banner = ("<div class='md-code-block'><div class='md-code-block-banner-wrap'>"
              "<div class='md-code-block-banner'><span>{lang}</span>"
              "<div><button>Copy</button><div role='button'><span>Download</span></div></div>"
              "</div></div><pre>{code}</pre></div>")
    md = render(page, "<p>Here:</p>" + banner.format(lang="text", code="CODE_9 = 1")
                + "<p>Done.</p>")
    assert md == "Here:\n\n```\nCODE_9 = 1\n```\n\nDone.", md
    md = render(page, banner.format(lang="python", code="x = 1"))
    assert md == "```python\nx = 1\n```", md


def test_a_sentence_beside_a_pre_is_kept(page):
    md = render(page, "<div>Run this first:<pre>make test</pre></div>")
    assert "Run this first:" in md and "```\nmake test\n```" in md, md


def test_chart_svg_labels_are_not_read(page):
    # An SVG element's tagName is lowercase, so 'SVG' in the skip list never
    # matched and ChatGPT's chart axis came through as "3.5%3.85%...2026..."
    # (2026-12-09).
    md = render(page, "<p>Rates stay high.</p><div class='chart'><svg><g><text>3.5%</text>"
                      "<text>3.85%</text><text>2026</text><text>2027</text></g></svg></div>"
                      "<p>Next point.</p>")
    assert "3.85%" not in md and "2026" not in md
    assert "Rates stay high." in md and "Next point." in md
