export type ArtifactSkillName = "pptx" | "docx" | "xlsx" | "pdf" | "general";

export type ArtifactSkill = {
  name: ArtifactSkillName;
  description: string;
  instructions: string;
};

const SKILLS: Record<ArtifactSkillName, ArtifactSkill> = {
  pptx: {
    name: "pptx",
    description: "Create or revise PowerPoint presentations, slide decks, and .pptx files.",
    instructions: `PPTX quality workflow:
1. Plan the audience, desired decision, narrative arc, and slide roles before coding.
2. Use a 16:9 canvas, a restrained topic-specific palette, readable contrast, consistent margins, and clear title/body hierarchy.
3. Vary layouts across the deck. Use useful charts, diagrams, images, icons, or composed shapes on content slides; avoid repetitive title-and-bullet pages.
4. Keep body copy concise and left aligned. Use consistent spacing and prevent text, citations, and decorative elements from colliding.
5. Keep imports minimal and use this known-good set only: from pptx import Presentation; from pptx.enum.shapes import MSO_SHAPE; from pptx.enum.text import MSO_AUTO_SIZE, PP_ALIGN; from pptx.dml.color import RGBColor; from pptx.util import Inches, Pt. Do not import other pptx names unless essential.
6. Use add_textbox(left, top, width, height) and add_shape(MSO_SHAPE.ROUNDED_RECTANGLE, left, top, width, height), with lowercase argument names and Inches values for every coordinate. For flow diagrams, place arrow characters in narrow text boxes between shapes; do not use add_connector.
7. A slide created from slide_layouts[6] is blank: slide.shapes.title is None and it has no placeholders. Add titles, subtitles, labels, and arrows with separate add_textbox calls. Avoid multiline Python string literals in generated code.
8. Reopen the deck with python-pptx. Verify slide count, expected titles, meaningful text, shape bounds, text density, placeholder removal, and package integrity.
9. If LibreOffice is available, render or convert the deck as an additional structural check. Fix every detected defect before delivery.`,
  },
  docx: {
    name: "docx",
    description: "Create or revise professional Word documents, reports, memos, proposals, letters, and .docx files.",
    instructions: `DOCX quality workflow:
1. Plan the audience, purpose, section hierarchy, and document conventions before coding.
2. Set page size and margins explicitly. Use real heading styles, paragraph spacing, page breaks, lists, headers, footers, and page numbers where appropriate.
3. Use real Word numbering and bullet structures rather than typed bullet characters. Keep tables within page width and repeat header rows for long tables.
4. Use consistent typography and restrained color. Avoid dense walls of text, stranded headings, and accidental blank paragraphs.
5. Reopen with python-docx. Verify section order, headings, paragraphs, tables, relationships, page settings, embedded media, and OOXML zip integrity.
6. Fix missing content, broken relationships, malformed tables, and layout risks before delivery.`,
  },
  xlsx: {
    name: "xlsx",
    description: "Create or revise Excel workbooks, spreadsheets, financial models, tables, charts, and .xlsx files.",
    instructions: `XLSX quality workflow:
1. Plan workbook purpose, inputs, calculations, outputs, assumptions, and sheet structure before coding.
2. Use descriptive sheet names, visible titles, frozen headers where useful, filters, sensible widths, consistent professional formatting, and correct number formats.
3. Put calculations in Excel formulas with cell references instead of hardcoded computed values. Separate and label assumptions; document external sources.
4. Add charts only when they clarify the data. Avoid merged-cell-heavy layouts and hidden logic.
5. Reopen with openpyxl in formula and data-only modes. Verify formulas, ranges, references, sheet names, expected values, and absence of Excel error values.
6. Set recalculation on load. If LibreOffice is available, recalculate and scan again. Fix formula, reference, and formatting defects before delivery.`,
  },
  pdf: {
    name: "pdf",
    description: "Create polished PDF reports, forms, handouts, and other .pdf deliverables.",
    instructions: `PDF quality workflow:
1. Plan page geometry, hierarchy, reading order, repeated furniture, and content flow before coding.
2. Use deliberate typography, whitespace, margins, contrast, and page numbers where useful. Prefer flowing layout APIs for reports and fixed canvas drawing only for fixed designs.
3. Prevent clipped text, orphaned headings, split rows, overlapping elements, blank pages, and inaccessible low-contrast content.
4. Reopen with pypdf. Verify page count, media boxes, metadata, expected extractable text, reading order, and absence of blank or malformed pages.
5. Render pages when a renderer is available and repair visual defects before delivery.`,
  },
  general: {
    name: "general",
    description: "Create downloadable files that are not primarily PPTX, DOCX, XLSX, or PDF.",
    instructions: `General artifact quality workflow:
1. Choose the file type that best matches the requested use.
2. Plan its information structure and usability before coding.
3. Use structured library APIs instead of ad hoc binary or string manipulation.
4. Reopen the result with an independent parser, verify expected content and structure, and repair defects before delivery.`,
  },
};

export function artifactSkillCatalog(): Array<Pick<ArtifactSkill, "name" | "description">> {
  return Object.values(SKILLS).map(({ name, description }) => ({ name, description }));
}

export function loadArtifactSkill(name: ArtifactSkillName): ArtifactSkill {
  return SKILLS[name];
}

export function isArtifactSkillName(value: unknown): value is ArtifactSkillName {
  return typeof value === "string" && Object.hasOwn(SKILLS, value);
}
