import { describe, it, expect, afterAll } from 'vitest';
import * as XLSX from 'xlsx';
import JSZip from 'jszip';
import sharp from 'sharp';
import { StudyPlanParserService } from '../services/studyPlanParserService.js';

const parser = new StudyPlanParserService();

afterAll(async () => {
  await parser.terminate();
});

describe('StudyPlanParserService', () => {
  it('parses standard StudyPlan JSON and flat course array JSON', async () => {
    const flatJson = JSON.stringify([
      { courseName: 'Thesis', courseCode: 'CS 404', credits: 6, semester: '2804' },
      { courseName: 'Software Engineering', courseCode: 'CS 401*', credits: 4, semester: '2028/04' },
    ]);
    const res = await parser.parseText(flatJson, 'courses.json');
    expect(res.plan.semesters).toHaveLength(1);
    expect(res.plan.semesters[0].semesterCode).toBe('202804');
    expect(res.plan.semesters[0].courses).toHaveLength(2);
    expect(res.plan.semesters[0].courses[1].normalizedCodes).toEqual(['CS401']);
    expect(res.plan.semesters[0].courses[1].kind).toBe('elective');

    // Re-importing exported StudyPlan JSON preserves structure
    const roundTrip = await parser.parseText(JSON.stringify(res.plan), 'export.json');
    expect(roundTrip.plan.semesters).toHaveLength(1);
    expect(roundTrip.plan.semesters[0].courses).toHaveLength(2);
  });

  it('parses CSV and XLSX multi-column XMUM layout and tags Pass/Fail courses', async () => {
    const rows = [
      ['Intake: 2024/09'],
      ['YEAR 4'],
      ['SEMESTER 1 (18 WEEKS) - 2709', '', '', '', 'SEMESTER 3 (18 WEEKS) - 2804', '', '', ''],
      ['Name of Course', 'Code of Course', 'Classification', 'Credit Value', 'Name of Course', 'Code of Course', 'Classification', 'Credit Value'],
      ['Industrial Training and Practicum', 'CS 400', 'Ind. Training', 9, 'Thesis', 'CS 404', 'Major Core', 6],
      ['', '', '', '', 'Student to choose 2 out of 3 courses (7 credits):', '', '', ''],
      ['', '', '', '', 'Software Engineering', 'CS 401*', 'Major Elective', 4],
      ['', '', '', '', 'Systems Architecture', 'CS 402*', 'Major Elective', 3],
      ['', '', '', '', 'Principles of Database System', 'CS 403*', 'Major Elective', 4],
      ['TOTAL CREDIT VALUE', '', '', 9, 'TOTAL CREDIT VALUE', '', '', 13],
    ];
    const ws = XLSX.utils.aoa_to_sheet(rows);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Plan');
    const xlsxBuf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer;

    const res = await parser.parseFile({
      buffer: xlsxBuf,
      originalName: 'sample-study-plan.xlsx',
      mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    });

    expect(res.plan.intake).toBe('2024/09');
    expect(res.plan.semesters).toHaveLength(2);
    expect(res.plan.semesters[0].semesterCode).toBe('202709');
    expect(res.plan.semesters[0].courses[0].courseCode).toBe('CS 400');
    expect(res.plan.semesters[0].courses[0].isPassFail).toBe(true);

    const sem2804 = res.plan.semesters[1];
    expect(sem2804.semesterCode).toBe('202804');
    expect(sem2804.electiveGroups).toHaveLength(1);
    expect(sem2804.electiveGroups[0].pickCount).toBe(2);
    expect(sem2804.courses).toHaveLength(4);
    expect(sem2804.courses.filter((c) => c.electiveGroupId)).toHaveLength(3);
  });

  it('parses DOCX XML tables cleanly', async () => {
    const xml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
      <w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
        <w:body>
          <w:p><w:r><w:t>Intake: 2024/09</w:t></w:r></w:p>
          <w:tbl>
            <w:tr><w:tc><w:tcPr><w:gridSpan w:val="4"/></w:tcPr><w:p><w:r><w:t>SEMESTER 3 (18 WEEKS) - 2804</w:t></w:r></w:p></w:tc></w:tr>
            <w:tr>
              <w:tc><w:p><w:r><w:t>Name of Course</w:t></w:r></w:p></w:tc>
              <w:tc><w:p><w:r><w:t>Code of Course</w:t></w:r></w:p></w:tc>
              <w:tc><w:p><w:r><w:t>Classification</w:t></w:r></w:p></w:tc>
              <w:tc><w:p><w:r><w:t>Credit Value</w:t></w:r></w:p></w:tc>
            </w:tr>
            <w:tr>
              <w:tc><w:p><w:r><w:t>Thesis</w:t></w:r></w:p></w:tc>
              <w:tc><w:p><w:r><w:t>CS 404</w:t></w:r></w:p></w:tc>
              <w:tc><w:p><w:r><w:t>Major Core</w:t></w:r></w:p></w:tc>
              <w:tc><w:p><w:r><w:t>6</w:t></w:r></w:p></w:tc>
            </w:tr>
            <w:tr>
              <w:tc><w:p><w:r><w:t>Software Engineering</w:t></w:r></w:p></w:tc>
              <w:tc><w:p><w:r><w:t>CS 401*</w:t></w:r></w:p></w:tc>
              <w:tc><w:p><w:t>Major Elective</w:t></w:p></w:tc>
              <w:tc><w:p><w:r><w:t>4</w:t></w:r></w:p></w:tc>
            </w:tr>
          </w:tbl>
        </w:body>
      </w:document>`;
    const zip = new JSZip();
    zip.file('word/document.xml', xml);
    const docxBuf = await zip.generateAsync({ type: 'nodebuffer' });

    const res = await parser.parseFile({
      buffer: docxBuf,
      originalName: 'sample-plan.docx',
      mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    });

    expect(res.parserUsed).toBe('docx-table');
    expect(res.plan.intake).toBe('2024/09');
    expect(res.plan.semesters).toHaveLength(1);
    expect(res.plan.semesters[0].semesterCode).toBe('202804');
    expect(res.plan.semesters[0].courses).toHaveLength(2);
  });

  it('parses pasted plain text and TSV lines', async () => {
    const text = `
      SEMESTER 3 (18 WEEKS) - 2804
      Thesis | CS 404 | Major Core | 6
      Student to choose 2 out of 3 courses (7 credits):
      Software Engineering | CS 401* | Major Elective | 4
      Systems Architecture | CS 402* | Major Elective | 3
      Principles of Database System | CS 403* | Major Elective | 4
    `;
    const res = await parser.parseText(text);
    expect(res.plan.semesters).toHaveLength(1);
    const sem = res.plan.semesters[0];
    expect(sem.semesterCode).toBe('202804');
    expect(sem.electiveGroups).toHaveLength(1);
    expect(sem.electiveGroups[0].pickCount).toBe(2);
    expect(sem.courses.map((c) => c.normalizedCodes[0])).toEqual([
      'CS404',
      'CS401',
      'CS402',
      'CS403',
    ]);
  });

  it('parses synthetic multi-semester horizontal PNG screenshot via OCR layout engine', async () => {
    const svg = `
      <svg xmlns="http://www.w3.org/2000/svg" width="1840" height="360">
        <rect width="1840" height="360" fill="#ffffff"/>
        <!-- Left semester table -->
        <rect x="20" y="20" width="860" height="300" fill="none" stroke="#333" stroke-width="1.5"/>
        <text x="230" y="54" font-size="22" font-weight="bold" font-family="sans-serif" fill="#000">SEMESTER 1 (18 WEEKS) - 2709</text>
        <text x="36" y="100" font-size="18" font-weight="bold" font-family="sans-serif" fill="#000">Name of Course</text>
        <text x="450" y="100" font-size="18" font-weight="bold" font-family="sans-serif" fill="#000">Code of Course</text>
        <text x="610" y="100" font-size="18" font-weight="bold" font-family="sans-serif" fill="#000">Classification</text>
        <text x="760" y="100" font-size="18" font-weight="bold" font-family="sans-serif" fill="#000">Credit Value</text>

        <text x="36" y="154" font-size="17" font-family="sans-serif" fill="#000">Industrial Training and Practicum</text>
        <text x="465" y="154" font-size="17" font-family="sans-serif" fill="#000">CSC 400</text>
        <text x="615" y="154" font-size="17" font-family="sans-serif" fill="#000">Ind. Training</text>
        <text x="805" y="154" font-size="17" font-family="sans-serif" fill="#000">9</text>

        <text x="36" y="295" font-size="18" font-weight="bold" font-family="sans-serif" fill="#000">TOTAL CREDIT VALUE</text>
        <text x="805" y="295" font-size="18" font-weight="bold" font-family="sans-serif" fill="#000">9</text>

        <!-- Right semester table -->
        <rect x="940" y="20" width="880" height="300" fill="none" stroke="#333" stroke-width="1.5"/>
        <text x="1140" y="54" font-size="22" font-weight="bold" font-family="sans-serif" fill="#000">SEMESTER 3 (18 WEEKS) - 2804</text>
        <text x="956" y="100" font-size="18" font-weight="bold" font-family="sans-serif" fill="#000">Name of Course</text>
        <text x="1370" y="100" font-size="18" font-weight="bold" font-family="sans-serif" fill="#000">Code of Course</text>
        <text x="1530" y="100" font-size="18" font-weight="bold" font-family="sans-serif" fill="#000">Classification</text>
        <text x="1680" y="100" font-size="18" font-weight="bold" font-family="sans-serif" fill="#000">Credit Value</text>

        <text x="956" y="154" font-size="17" font-family="sans-serif" fill="#000">Thesis</text>
        <text x="1385" y="154" font-size="17" font-family="sans-serif" fill="#000">CSC 404</text>
        <text x="1535" y="154" font-size="17" font-family="sans-serif" fill="#000">Major Core</text>
        <text x="1725" y="154" font-size="17" font-family="sans-serif" fill="#000">6</text>

        <text x="956" y="204" font-size="17" font-family="sans-serif" fill="#000">Software Engineering</text>
        <text x="1385" y="204" font-size="17" font-family="sans-serif" fill="#000">CSC 401*</text>
        <text x="1535" y="204" font-size="17" font-family="sans-serif" fill="#000">Major Elective</text>
        <text x="1725" y="204" font-size="17" font-family="sans-serif" fill="#000">4</text>

        <text x="956" y="254" font-size="17" font-family="sans-serif" fill="#000">Database Systems</text>
        <text x="1385" y="254" font-size="17" font-family="sans-serif" fill="#000">CSC 403*</text>
        <text x="1535" y="254" font-size="17" font-family="sans-serif" fill="#000">Major Elective</text>
        <text x="1725" y="254" font-size="17" font-family="sans-serif" fill="#000">4</text>

        <text x="956" y="298" font-size="18" font-weight="bold" font-family="sans-serif" fill="#000">TOTAL CREDIT VALUE</text>
        <text x="1715" y="298" font-size="18" font-weight="bold" font-family="sans-serif" fill="#000">14</text>
      </svg>
    `;

    const pngBuf = await sharp(Buffer.from(svg)).png().toBuffer();
    const res = await parser.parseFile({
      buffer: pngBuf,
      originalName: 'synthetic-two-semesters.png',
      mimeType: 'image/png',
    });

    expect(res.parserUsed).toBe('image-ocr-multi-semester-layout');
    expect(res.plan.semesters).toHaveLength(2);
    expect(res.plan.semesters.map((s) => s.semesterCode)).toEqual(['202709', '202804']);
    expect(res.plan.semesters[0].courses).toHaveLength(1);
    expect(res.plan.semesters[0].courses[0].isPassFail).toBe(true);
    expect(res.plan.semesters[1].courses).toHaveLength(3);
  }, 20000);
});
