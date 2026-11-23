import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';

/**
 * Builds a clean 3-page sample PDF in memory using pdf-lib so the editor opens
 * with real selectable text, form-like fields, diagrams, and review clauses.
 */
export async function generateSamplePdfBytes(): Promise<Uint8Array> {
  const pdfDoc = await PDFDocument.create();
  const helvetica = await pdfDoc.embedFont(StandardFonts.Helvetica);
  const helveticaBold = await pdfDoc.embedFont(StandardFonts.HelveticaBold);
  const courier = await pdfDoc.embedFont(StandardFonts.Courier);

  const slateDark = rgb(0.06, 0.09, 0.16);
  const slateMuted = rgb(0.39, 0.45, 0.55);
  const borderGray = rgb(0.82, 0.85, 0.9);
  const accentBlue = rgb(0.15, 0.39, 0.92);
  const surfaceLight = rgb(0.96, 0.97, 0.99);

  // =========================================================================
  // PAGE 1: Engineering Specification & Sign-Off Form
  // =========================================================================
  const page1 = pdfDoc.addPage([612, 792]); // US Letter
  const { width: w1, height: h1 } = page1.getSize();

  // Header band
  page1.drawRectangle({
    x: 48,
    y: h1 - 92,
    width: w1 - 96,
    height: 44,
    color: slateDark,
  });

  page1.drawText('STRUCTURAL SPECIFICATION & ACCEPTANCE FORM', {
    x: 62,
    y: h1 - 68,
    size: 13,
    font: helveticaBold,
    color: rgb(1, 1, 1),
  });

  page1.drawText('DOCUMENT NO. ENG-2026-041', {
    x: 62,
    y: h1 - 83,
    size: 8.5,
    font: courier,
    color: rgb(0.75, 0.82, 0.93),
  });

  // Summary block
  page1.drawText('1. Project Overview', {
    x: 48,
    y: h1 - 124,
    size: 12,
    font: helveticaBold,
    color: slateDark,
  });

  const introLines = [
    'This specification defines the fabrication tolerances, inspection checkpoints, and formal acceptance',
    'sign-off requirements for the Modular Enclosure Assembly (Rev C). Use the ribbon tools above to',
    'highlight critical clauses, measure blueprint clearances, run Form Recognition, or place signatures.',
  ];
  introLines.forEach((line, i) => {
    page1.drawText(line, {
      x: 48,
      y: h1 - 144 - i * 15,
      size: 10,
      font: helvetica,
      color: slateMuted,
    });
  });

  // Deliverable table
  const tableTop = h1 - 210;
  page1.drawRectangle({
    x: 48,
    y: tableTop - 24,
    width: w1 - 96,
    height: 24,
    color: surfaceLight,
    borderColor: borderGray,
    borderWidth: 1,
  });

  page1.drawText('Item Code', { x: 58, y: tableTop - 16, size: 9, font: helveticaBold, color: slateDark });
  page1.drawText('Component Description', { x: 155, y: tableTop - 16, size: 9, font: helveticaBold, color: slateDark });
  page1.drawText('Tolerance', { x: 390, y: tableTop - 16, size: 9, font: helveticaBold, color: slateDark });
  page1.drawText('Status', { x: 495, y: tableTop - 16, size: 9, font: helveticaBold, color: slateDark });

  const rows = [
    ['ENC-101', 'Extruded Aluminum Side Frame (6061-T6)', '+/- 0.15 mm', 'Verified'],
    ['ENC-104', 'Thermal Gasket Seal & Compression Flange', '+/- 0.25 mm', 'Pending Review'],
    ['ENC-208', 'Stainless Mounting Bracket Assembly', '+/- 0.10 mm', 'Verified'],
    ['ENC-312', 'Front Access Inspection Hatch & Latch', '+/- 0.20 mm', 'Action Required'],
  ];

  rows.forEach((row, idx) => {
    const rowY = tableTop - 24 - (idx + 1) * 26;
    page1.drawRectangle({
      x: 48,
      y: rowY,
      width: w1 - 96,
      height: 26,
      borderColor: borderGray,
      borderWidth: 0.75,
    });
    page1.drawText(row[0], { x: 58, y: rowY + 9, size: 9, font: courier, color: accentBlue });
    page1.drawText(row[1], { x: 155, y: rowY + 9, size: 9.5, font: helvetica, color: slateDark });
    page1.drawText(row[2], { x: 390, y: rowY + 9, size: 9, font: courier, color: slateMuted });
    page1.drawText(row[3], { x: 495, y: rowY + 9, size: 9, font: helveticaBold, color: slateDark });
  });

  // Fillable Form Section (designed to work great with Form Field Recognition!)
  const formY = tableTop - 172;
  page1.drawText('2. Inspector & Sign-Off Details', {
    x: 48,
    y: formY + 24,
    size: 12,
    font: helveticaBold,
    color: slateDark,
  });

  page1.drawRectangle({
    x: 48,
    y: formY - 190,
    width: w1 - 96,
    height: 204,
    color: surfaceLight,
    borderColor: borderGray,
    borderWidth: 1,
  });

  const formFields = [
    { label: 'Inspector Name:', x: 64, y: formY - 20, lineW: 190 },
    { label: 'Inspection Date:', x: 350, y: formY - 20, lineW: 130 },
    { label: 'Department:', x: 64, y: formY - 62, lineW: 190 },
    { label: 'Email Address:', x: 350, y: formY - 62, lineW: 130 },
    { label: 'Notes / Comments:', x: 64, y: formY - 104, lineW: 400 },
    { label: 'Authorized Signature:', x: 64, y: formY - 158, lineW: 220 },
    { label: 'Approval Date:', x: 350, y: formY - 158, lineW: 130 },
  ];

  formFields.forEach((f) => {
    page1.drawText(f.label, {
      x: f.x,
      y: f.y,
      size: 9.5,
      font: helveticaBold,
      color: slateDark,
    });
    page1.drawLine({
      start: { x: f.x, y: f.y - 16 },
      end: { x: f.x + f.lineW, y: f.y - 16 },
      thickness: 1,
      color: slateMuted,
    });
  });

  // Footer
  page1.drawText('Page 1 of 3 — HezPDF Sample Engineering Packet', {
    x: 48,
    y: 36,
    size: 8.5,
    font: helvetica,
    color: slateMuted,
  });

  // =========================================================================
  // PAGE 2: Architectural / Mechanical Plan Sheet (ideal for Measurement & Markup)
  // =========================================================================
  const page2 = pdfDoc.addPage([612, 792]);
  const { width: w2, height: h2 } = page2.getSize();

  page2.drawText('SCHEMATIC BAY LAYOUT & CLEARANCE DIAGRAM', {
    x: 48,
    y: h2 - 58,
    size: 13,
    font: helveticaBold,
    color: slateDark,
  });
  page2.drawText('Scale 1:1 — Measure directly with the Measure tool (1 inch = 72 pt)', {
    x: 48,
    y: h2 - 76,
    size: 9.5,
    font: helvetica,
    color: slateMuted,
  });

  // Outer blueprint border
  page2.drawRectangle({
    x: 48,
    y: 96,
    width: w2 - 96,
    height: h2 - 196,
    borderColor: slateDark,
    borderWidth: 1.5,
  });

  // Subtle grid lines
  for (let gx = 96; gx < w2 - 48; gx += 48) {
    page2.drawLine({
      start: { x: gx, y: 96 },
      end: { x: gx, y: h2 - 100 },
      thickness: 0.35,
      color: borderGray,
    });
  }
  for (let gy = 144; gy < h2 - 100; gy += 48) {
    page2.drawLine({
      start: { x: 48, y: gy },
      end: { x: w2 - 48, y: gy },
      thickness: 0.35,
      color: borderGray,
    });
  }

  // Bay A
  page2.drawRectangle({
    x: 96,
    y: 440,
    width: 192,
    height: 168,
    color: rgb(0.93, 0.96, 1),
    borderColor: accentBlue,
    borderWidth: 1.5,
  });
  page2.drawText('BAY A — PRIMARY CHASSIS', {
    x: 112,
    y: 582,
    size: 10,
    font: helveticaBold,
    color: accentBlue,
  });
  page2.drawText('Width: 2.67 in (192 pt)', {
    x: 112,
    y: 564,
    size: 8.5,
    font: courier,
    color: slateMuted,
  });

  // Bay B
  page2.drawRectangle({
    x: 336,
    y: 440,
    width: 180,
    height: 168,
    color: surfaceLight,
    borderColor: slateDark,
    borderWidth: 1.5,
  });
  page2.drawText('BAY B — POWER MODULE', {
    x: 352,
    y: 582,
    size: 10,
    font: helveticaBold,
    color: slateDark,
  });
  page2.drawText('Clearance Zone: 48 pt gap', {
    x: 352,
    y: 564,
    size: 8.5,
    font: courier,
    color: slateMuted,
  });

  // Circular duct cutout
  page2.drawCircle({
    x: 192,
    y: 280,
    size: 62,
    color: rgb(0.98, 0.98, 0.99),
    borderColor: slateDark,
    borderWidth: 1.5,
  });
  page2.drawText('INTAKE PORT', {
    x: 158,
    y: 282,
    size: 9,
    font: helveticaBold,
    color: slateDark,
  });

  // Conduit corridor
  page2.drawRectangle({
    x: 312,
    y: 168,
    width: 204,
    height: 216,
    color: rgb(0.99, 0.98, 0.94),
    borderColor: rgb(0.85, 0.47, 0.02),
    borderWidth: 1.25,
  });
  page2.drawText('SERVICE CONDUIT ZONE', {
    x: 330,
    y: 356,
    size: 10,
    font: helveticaBold,
    color: rgb(0.71, 0.33, 0.04),
  });
  page2.drawText('Annotate revisions using Cloud or Callout tools.', {
    x: 330,
    y: 338,
    size: 8.5,
    font: helvetica,
    color: slateMuted,
  });

  page2.drawText('Page 2 of 3 — Schematic Clearance Sheet', {
    x: 48,
    y: 36,
    size: 8.5,
    font: helvetica,
    color: slateMuted,
  });

  // =========================================================================
  // PAGE 3: Compliance & Quality Review Checklist
  // =========================================================================
  const page3 = pdfDoc.addPage([612, 792]);
  const { width: w3, height: h3 } = page3.getSize();

  page3.drawText('QUALITY ASSURANCE & COMPLIANCE CHECKLIST', {
    x: 48,
    y: h3 - 64,
    size: 13,
    font: helveticaBold,
    color: slateDark,
  });
  page3.drawText('Use Checkmark, Highlight, or Search & Highlight to review each requirement.', {
    x: 48,
    y: h3 - 82,
    size: 9.5,
    font: helvetica,
    color: slateMuted,
  });

  const clauses = [
    {
      title: 'Clause 3.1 — Structural Fastener Torque Verification',
      body: 'All M6 stainless steel mounting fasteners must be torqued to 9.5 Nm and marked with tamper-evident lacquer prior to final enclosure sealing.',
    },
    {
      title: 'Clause 3.2 — Thermal Dissipation & Airflow Clearance',
      body: 'Maintain a minimum 25 mm unobstructed intake clearance around Bay A and Bay B ventilation louvers under continuous load testing.',
    },
    {
      title: 'Clause 3.3 — Ingress Protection Gasket Continuity',
      body: 'Inspect perimeter silicone compression seals for uniform seating along all four corners of the front inspection hatch.',
    },
    {
      title: 'Clause 3.4 — Grounding Continuity & Safety Labeling',
      body: 'Verify chassis earth bonding resistance below 0.10 Ohms and confirm high-contrast safety placards are affixed to the service conduit cover.',
    },
    {
      title: 'Clause 3.5 — Final Documentation & Archival Flatten',
      body: 'Once all review comments, measurements, and inspector signatures are applied, use Flatten to permanently embed markups before distribution.',
    },
  ];

  clauses.forEach((c, idx) => {
    const cy = h3 - 134 - idx * 108;
    page3.drawRectangle({
      x: 48,
      y: cy - 66,
      width: w3 - 96,
      height: 86,
      color: surfaceLight,
      borderColor: borderGray,
      borderWidth: 1,
    });

    // Checkbox box
    page3.drawRectangle({
      x: 64,
      y: cy - 4,
      width: 14,
      height: 14,
      color: rgb(1, 1, 1),
      borderColor: slateMuted,
      borderWidth: 1.2,
    });

    page3.drawText(c.title, {
      x: 90,
      y: cy - 1,
      size: 10.5,
      font: helveticaBold,
      color: slateDark,
    });

    // Simple 2-line wrap
    const words = c.body.split(' ');
    const line1: string[] = [];
    const line2: string[] = [];
    words.forEach((word) => {
      if ([...line1, word].join(' ').length <= 76) {
        line1.push(word);
      } else {
        line2.push(word);
      }
    });

    page3.drawText(line1.join(' '), {
      x: 90,
      y: cy - 26,
      size: 9.5,
      font: helvetica,
      color: slateMuted,
    });
    if (line2.length > 0) {
      page3.drawText(line2.join(' '), {
        x: 90,
        y: cy - 42,
        size: 9.5,
        font: helvetica,
        color: slateMuted,
      });
    }
  });

  page3.drawText('Page 3 of 3 — Quality Assurance Checklist', {
    x: 48,
    y: 36,
    size: 8.5,
    font: helvetica,
    color: slateMuted,
  });

  return pdfDoc.save();
}
