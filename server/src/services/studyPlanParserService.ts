import crypto from 'crypto';
import * as XLSX from 'xlsx';
import JSZip from 'jszip';
import * as cheerio from 'cheerio';
import Tesseract from 'tesseract.js';
import sharp from 'sharp';
import WordExtractor from 'word-extractor';
import {
  StudyPlan,
  StudyPlanCourse,
  StudyPlanCourseKind,
  StudyPlanElectiveGroup,
  StudyPlanParseResult,
  StudyPlanSemester,
  expandCourseCodes,
  formatSemesterLabel,
  isPassFailCourse,
  isPlaceholderCourseCode,
  normalizeCourseCode,
  normalizeSemesterCode,
} from '../shared/types/grade.js';

interface PdfTextItem {
  str: string;
  x: number;
  y: number;
  w: number;
  h?: number;
}

const CLASSIFICATION_REGEX =
  /\b(Common\s+Core|Major\s+Core|Major\s+Elective|Gen\.?\s*Elective|General\s+Elective|Compulsory|Ind\.?\s*Training|Industrial\s+Training(?:\s+and\s+academic\s+research\s+projects)?|University\s+Core|Elective|Core|MPU)\b/i;

const COURSE_CODE_REGEX =
  /\b((?:[A-Z]{2,5}\s*\d{3,4}[A-Z]?|MPU\s*\d(?:\.\d)?(?:-[A-Z])?|G[xX]{2,5})(?:\s*\/\s*(?:[A-Z]{2,5}\s*\d{3,4}[A-Z]?|MPU\s*\d(?:\.\d)?(?:-[A-Z])?))?)\b[*°"'%]?/;

function randomId(prefix: string): string {
  return `${prefix}-${crypto.randomUUID().slice(0, 8)}`;
}

function cleanText(raw: string): string {
  return raw
    .replace(/\uFFFD/g, ' - ')
    .replace(/[\u0000-\u001F\u007F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function cleanCourseName(raw: string): string {
  return cleanText(raw)
    .replace(/^[\[\]|{}()_—–\-:•·]+/, '')
    .replace(/[\[\]|{}*°"'%]+$/, '')
    .replace(/\s*\/\s*/g, ' / ')
    .replace(/\s+-\s+/g, ' - ')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

function cleanCourseCodeDisplay(raw: string): string {
  return cleanText(raw)
    .replace(/^[\[\]|{}()]+/, '')
    .replace(/[\[\]|{}°"'%]+$/g, '')
    .replace(/\s*\/\s*/g, ' / ')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

function detectIntake(text: string): string | undefined {
  const m = text.match(/Intake\s*[:：]?\s*(\d{4}[/\-]\d{2}|\d{4})/i);
  return m ? m[1].replace('-', '/') : undefined;
}

function parseElectiveBanner(text: string): {
  ruleText: string;
  pickCount: number;
  targetCredits?: number;
} | null {
  const cleaned = cleanText(text);
  // English XMUM format: "Student to choose 2 out of 3 courses (7 credits):"
  const en = cleaned.match(
    /(?:student\s+to\s+)?choose\s+(\d+)\s+out\s+of\s+(\d+)\s+courses?(?:\s*\((\d+(?:\.\d+)?)\s*credits?\))?/i
  );
  if (en) {
    return {
      ruleText: cleaned.replace(/:$/, ''),
      pickCount: parseInt(en[1], 10),
      targetCredits: en[3] ? parseFloat(en[3]) : undefined,
    };
  }

  // Generic Chinese/English: "3选2" / "任选2门" / "Choose 2"
  const zh1 = cleaned.match(/(\d+)\s*选\s*(\d+)/);
  if (zh1) {
    return {
      ruleText: cleaned,
      pickCount: parseInt(zh1[2], 10),
    };
  }
  const zh2 = cleaned.match(/任选\s*(\d+)\s*门/);
  if (zh2) {
    return {
      ruleText: cleaned,
      pickCount: parseInt(zh2[1], 10),
    };
  }
  return null;
}

function parseSemesterHeader(text: string): {
  semesterCode: string;
  label: string;
  semesterIndex?: number;
  year?: number;
} | null {
  const cleaned = cleanText(text);
  if (!cleaned) return null;

  // e.g. "SEMESTER 3 (18 WEEKS) - 2704" or "SEMESTER 2 (6 WEEKS) -2502"
  const semMatch = cleaned.match(
    /(?:YEAR\s*(\d+)\s*[-·/,\s]*)?SEMESTER\s*(\d+)(?:\s*\([^)]*\))?(?:\s*[-–—:]\s*([A-Za-z0-9/\-]+))?/i
  );
  if (semMatch) {
    const year = semMatch[1] ? parseInt(semMatch[1], 10) : undefined;
    const semIdx = parseInt(semMatch[2], 10);
    const rawCode = semMatch[3] || cleaned;
    const semesterCode = normalizeSemesterCode(rawCode);
    const label = semesterCode
      ? `${year ? `Year ${year} · ` : ''}Semester ${semIdx} (${formatSemesterLabel(semesterCode)})`
      : cleaned;
    return { semesterCode, label, semesterIndex: semIdx, year };
  }

  // Standalone semester header like "2027/04", "202704", "第3学期 2704", "Y4S3 2704"
  if (cleaned.length <= 40 && !/total\s+credit/i.test(cleaned) && !/intake/i.test(cleaned)) {
    const norm = normalizeSemesterCode(cleaned);
    if (norm && (cleaned.length <= 16 || /sem|学期|term|y\d/i.test(cleaned))) {
      return {
        semesterCode: norm,
        label: formatSemesterLabel(norm),
      };
    }
  }

  return null;
}

function classifyCourseKind(
  code: string,
  classification: string | undefined,
  courseName: string,
  electiveGroupId?: string
): StudyPlanCourseKind {
  if (
    isPlaceholderCourseCode(code) ||
    /select\s+from\s+table/i.test(courseName) ||
    /gen\.?\s*elective|general\s+elective|通识选修/i.test(classification || '')
  ) {
    return 'gen-elective';
  }
  if (
    electiveGroupId ||
    /elective|选修/i.test(classification || '') ||
    /\*$/.test(code.trim())
  ) {
    return 'elective';
  }
  return 'required';
}

function buildCourse(params: {
  courseName: string;
  courseCode?: string;
  classification?: string;
  credits: number;
  electiveGroupId?: string;
}): StudyPlanCourse {
  const courseName = cleanCourseName(params.courseName);
  const rawCode = cleanCourseCodeDisplay(params.courseCode || '');
  const classification = params.classification ? cleanText(params.classification) : undefined;
  const kind = classifyCourseKind(rawCode, classification, courseName, params.electiveGroupId);
  let displayCode = rawCode.replace(/\*+$/, '').trim();
  // 通识选修占位符在 OCR 中常被误识为 "Goo" / "Gxxx"，统一规范为 Gxxxx
  if (kind === 'gen-elective' && (!displayCode || /^G[oOxX0-9*]{1,6}$/i.test(displayCode))) {
    displayCode = 'Gxxxx';
  }
  const normalizedCodes = kind === 'gen-elective' ? [] : expandCourseCodes(displayCode);
  const passFail =
    kind !== 'gen-elective' &&
    isPassFailCourse({ courseName, courseCode: displayCode, classification });

  return {
    id: randomId('spc'),
    courseName,
    courseCode: displayCode,
    normalizedCodes,
    classification,
    credits: params.credits,
    kind,
    electiveGroupId: params.electiveGroupId,
    ...(passFail ? { isPassFail: true } : {}),
  };
}

function isSummaryOrHeaderNoise(text: string): boolean {
  const t = cleanText(text).toLowerCase();
  if (!t) return true;
  if (/^total\s*credit/.test(t)) return true;
  if (/^name\s+of\s+course/.test(t)) return true;
  if (/^code\s+of(\s+course)?$/.test(t)) return true;
  if (/^classification$/.test(t)) return true;
  if (/^credit(\s+value)?$/.test(t)) return true;
  if (/^course$/.test(t) || /^value$/.test(t)) return true;
  if (/^year\s+\d+$/.test(t)) return true;
  if (/^intake\s*:/.test(t)) return true;
  return false;
}

export class StudyPlanParserService {
  private ocrWorker: Tesseract.Worker | null = null;

  private async getOcrWorker(lang = 'eng'): Promise<Tesseract.Worker> {
    if (!this.ocrWorker) {
      this.ocrWorker = await Tesseract.createWorker(lang);
    }
    return this.ocrWorker;
  }

  async terminate(): Promise<void> {
    if (this.ocrWorker) {
      await this.ocrWorker.terminate();
      this.ocrWorker = null;
    }
  }

  /**
   * 根据文件扩展名 / MIME 类型分发到对应解析器
   */
  async parseFile(params: {
    buffer: Buffer;
    originalName: string;
    mimeType: string;
  }): Promise<StudyPlanParseResult> {
    const { buffer, originalName, mimeType } = params;
    const ext = originalName.toLowerCase().split('.').pop() || '';

    if (ext === 'json' || mimeType === 'application/json') {
      return this.parseJson(buffer.toString('utf-8'), originalName);
    }

    if (
      ext === 'xlsx' ||
      ext === 'xls' ||
      ext === 'csv' ||
      mimeType.includes('spreadsheet') ||
      mimeType === 'application/vnd.ms-excel' ||
      mimeType === 'text/csv'
    ) {
      return this.parseSpreadsheet(buffer, originalName);
    }

    if (
      ext === 'docx' ||
      mimeType === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
    ) {
      return this.parseDocx(buffer, originalName);
    }

    if (ext === 'doc' || mimeType === 'application/msword') {
      return this.parseDoc(buffer, originalName);
    }

    if (ext === 'pdf' || mimeType === 'application/pdf') {
      return this.parsePdf(buffer, originalName);
    }

    if (
      mimeType.startsWith('image/') ||
      ['png', 'jpg', 'jpeg', 'webp', 'bmp', 'gif', 'tif', 'tiff'].includes(ext)
    ) {
      return this.parseImage(buffer, originalName);
    }

    // 兜底当作纯文本解析（如 .txt / .tsv）
    return this.parseText(buffer.toString('utf-8'), originalName);
  }

  /**
   * 粘贴文本解析（支持 JSON、TSV/CSV 表格、以及自由文本行）
   */
  async parseText(rawText: string, sourceFileName?: string): Promise<StudyPlanParseResult> {
    const trimmed = rawText.trim();
    if (!trimmed) {
      throw new Error('输入内容为空，请粘贴培养方案文本或上传文件');
    }

    // 1) JSON
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
      try {
        return this.parseJson(trimmed, sourceFileName || '粘贴的 JSON');
      } catch {
        // 不是合法 JSON，继续按表格/文本解析
      }
    }

    // 2) TSV / CSV 表格检测
    const lines = trimmed.split(/\r?\n/).filter((l) => l.trim().length > 0);
    const tabLines = lines.filter((l) => l.includes('\t')).length;
    if (tabLines >= Math.max(2, Math.floor(lines.length * 0.4))) {
      const matrix = lines.map((line) => line.split('\t').map((c) => cleanText(c)));
      const gridResult = this.parseMatrix(matrix, sourceFileName || '粘贴的表格', 'paste-tsv');
      if (gridResult.plan.semesters.some((s) => s.courses.length > 0)) {
        return gridResult;
      }
    }

    // 3) 行文本解析
    return this.parseLineText(trimmed, sourceFileName || '粘贴文本', 'text-lines');
  }

  /**
   * 解析标准 StudyPlan JSON 或通用课程数组 JSON
   */
  parseJson(raw: string, sourceFileName?: string): StudyPlanParseResult {
    const parsed = JSON.parse(raw);
    const warnings: string[] = [];

    // 情况 A: 已经是 StudyPlan 结构
    if (parsed && typeof parsed === 'object' && Array.isArray(parsed.semesters)) {
      const semesters: StudyPlanSemester[] = parsed.semesters
        .map((sem: Partial<StudyPlanSemester>, idx: number): StudyPlanSemester => {
          const semesterCode = normalizeSemesterCode(sem.semesterCode || sem.label);
          const electiveGroups: StudyPlanElectiveGroup[] = Array.isArray(sem.electiveGroups)
            ? sem.electiveGroups.map((eg) => ({
                id: eg.id || randomId('eg'),
                ruleText: eg.ruleText || `Choose ${eg.pickCount || 1}`,
                pickCount: Number(eg.pickCount) || 1,
                targetCredits: eg.targetCredits ? Number(eg.targetCredits) : undefined,
              }))
            : [];
          const courses: StudyPlanCourse[] = Array.isArray(sem.courses)
            ? sem.courses
                .filter((c) => c && c.courseName && Number(c.credits) > 0)
                .map((c) => {
                  const built = buildCourse({
                    courseName: String(c.courseName),
                    courseCode: c.courseCode ? String(c.courseCode) : '',
                    classification: c.classification ? String(c.classification) : undefined,
                    credits: Number(c.credits),
                    electiveGroupId: c.electiveGroupId,
                  });
                  if (c.kind === 'required' || c.kind === 'elective' || c.kind === 'gen-elective') {
                    built.kind = c.kind;
                  }
                  if (c.id) built.id = String(c.id);
                  return built;
                })
            : [];

          return {
            id: sem.id || randomId('sem'),
            semesterCode,
            label:
              sem.label ||
              (semesterCode ? formatSemesterLabel(semesterCode) : `Semester ${idx + 1}`),
            year: sem.year,
            semesterIndex: sem.semesterIndex,
            courses,
            electiveGroups,
            totalCredits: sem.totalCredits ? Number(sem.totalCredits) : undefined,
          };
        })
        .filter((s: StudyPlanSemester) => s.courses.length > 0);

      if (semesters.length === 0) {
        throw new Error('JSON 中未找到有效课程数据');
      }

      return {
        plan: {
          id: parsed.id || randomId('plan'),
          name: parsed.name || `Study Plan${parsed.intake ? ` (${parsed.intake})` : ''}`,
          intake: parsed.intake,
          program: parsed.program,
          importedAt: Date.now(),
          sourceFileName,
          semesters,
        },
        warnings,
        parserUsed: 'json-study-plan',
      };
    }

    // 情况 B: 课程数组（直接数组或 { courses: [...] }）
    const courseArray = Array.isArray(parsed)
      ? parsed
      : Array.isArray(parsed?.courses)
      ? parsed.courses
      : null;

    if (!courseArray) {
      throw new Error('无法识别的 JSON 结构，需包含 semesters 或 courses 数组');
    }

    const semMap = new Map<string, StudyPlanSemester>();
    for (const item of courseArray) {
      if (!item || typeof item !== 'object') continue;
      const name = item.courseName || item.name || item.title || item['Name of Course'];
      const code = item.courseCode || item.code || item['Code of Course'] || '';
      const credits = parseFloat(item.credits ?? item.credit ?? item['Credit Value'] ?? '0');
      const classification = item.classification || item.type || item.Classification;
      const rawSem = item.semester || item.semesterCode || item.term || '';
      if (!name || isNaN(credits) || credits <= 0) continue;

      const semCode = normalizeSemesterCode(String(rawSem));
      const key = semCode || String(rawSem).trim() || '未指定学期';
      let sem = semMap.get(key);
      if (!sem) {
        sem = {
          id: randomId('sem'),
          semesterCode: semCode,
          label: semCode ? formatSemesterLabel(semCode) : key,
          courses: [],
          electiveGroups: [],
        };
        semMap.set(key, sem);
      }
      sem.courses.push(
        buildCourse({
          courseName: String(name),
          courseCode: String(code),
          classification: classification ? String(classification) : undefined,
          credits,
        })
      );
    }

    const semesters = Array.from(semMap.values()).filter((s) => s.courses.length > 0);
    if (semesters.length === 0) {
      throw new Error('JSON 课程数组中未找到有效课程（需要课程名与学分）');
    }

    return {
      plan: {
        id: randomId('plan'),
        name: parsed?.name || sourceFileName?.replace(/\.[^.]+$/, '') || '导入的培养方案',
        intake: parsed?.intake,
        program: parsed?.program,
        importedAt: Date.now(),
        sourceFileName,
        semesters,
      },
      warnings,
      parserUsed: 'json-courses',
    };
  }

  /**
   * 解析 Excel (.xlsx / .xls) 与 CSV
   */
  parseSpreadsheet(buffer: Buffer, sourceFileName?: string): StudyPlanParseResult {
    const workbook = XLSX.read(buffer, { type: 'buffer' });
    const allSemesters: StudyPlanSemester[] = [];
    const warnings: string[] = [];
    let intake: string | undefined;

    for (const sheetName of workbook.SheetNames) {
      const sheet = workbook.Sheets[sheetName];
      const rows = XLSX.utils.sheet_to_json<unknown[]>(sheet, {
        header: 1,
        defval: '',
        blankrows: false,
      });
      const matrix = rows.map((row) =>
        (Array.isArray(row) ? row : []).map((cell) => cleanText(String(cell ?? '')))
      );
      if (matrix.length === 0) continue;

      const res = this.parseMatrix(matrix, sourceFileName, 'spreadsheet');
      if (!intake && res.plan.intake) intake = res.plan.intake;
      allSemesters.push(...res.plan.semesters);
      warnings.push(...res.warnings);
    }

    if (allSemesters.length === 0) {
      throw new Error('表格中未识别到有效课程，请确认包含课程名和学分列');
    }

    const merged = this.mergeAndSortSemesters(allSemesters);
    return {
      plan: {
        id: randomId('plan'),
        name: intake
          ? `Study Plan (Intake ${intake})`
          : sourceFileName?.replace(/\.[^.]+$/, '') || '导入的培养方案',
        intake,
        importedAt: Date.now(),
        sourceFileName,
        semesters: merged,
      },
      warnings: Array.from(new Set(warnings)),
      parserUsed: 'spreadsheet',
    };
  }

  /**
   * 解析 .docx（直接解析 word/document.xml 中的表格结构，保留单元格行列关系）
   */
  async parseDocx(buffer: Buffer, sourceFileName?: string): Promise<StudyPlanParseResult> {
    const zip = await JSZip.loadAsync(buffer);
    const docXmlFile = zip.file('word/document.xml');
    if (!docXmlFile) {
      throw new Error('无效的 .docx 文件');
    }

    const xml = await docXmlFile.async('string');
    const $ = cheerio.load(xml, { xmlMode: true });

    // 提取全局文本中的 Intake
    const fullText = $('w\\:t')
      .map((_, el) => $(el).text())
      .get()
      .join(' ');
    const intake = detectIntake(fullText);

    const allSemesters: StudyPlanSemester[] = [];
    const warnings: string[] = [];

    $('w\\:tbl').each((_, tbl) => {
      const matrix: string[][] = [];
      $(tbl)
        .children('w\\:tr')
        .each((__, tr) => {
          const rowCells: string[] = [];
          $(tr)
            .children('w\\:tc')
            .each((___, tc) => {
              const spanStr = $(tc).find('w\\:gridSpan').attr('w:val');
              const span = spanStr ? Math.max(1, parseInt(spanStr, 10)) : 1;
              const paragraphs = $(tc)
                .find('w\\:p')
                .map((____, p) =>
                  $(p)
                    .find('w\\:t')
                    .map((_____, t) => $(t).text())
                    .get()
                    .join('')
                    .trim()
                )
                .get()
                .filter(Boolean);
              const cellText = cleanText(paragraphs.join(' '));
              rowCells.push(cellText);
              // 保留合并列占位以对齐列索引
              for (let s = 1; s < span; s++) {
                rowCells.push('');
              }
            });
          if (rowCells.some((c) => c.length > 0)) {
            matrix.push(rowCells);
          }
        });

      if (matrix.length > 0) {
        const res = this.parseMatrix(matrix, sourceFileName, 'docx-table');
        allSemesters.push(...res.plan.semesters);
        warnings.push(...res.warnings);
      }
    });

    if (allSemesters.length > 0) {
      const merged = this.mergeAndSortSemesters(allSemesters);
      return {
        plan: {
          id: randomId('plan'),
          name: intake
            ? `Study Plan (Intake ${intake})`
            : sourceFileName?.replace(/\.[^.]+$/, '') || '导入的培养方案',
          intake,
          importedAt: Date.now(),
          sourceFileName,
          semesters: merged,
        },
        warnings: Array.from(new Set(warnings)),
        parserUsed: 'docx-table',
      };
    }

    // 若 Word 中没有表格，退回到段落文本解析
    const paraLines = $('w\\:p')
      .map((_, p) =>
        $(p)
          .find('w\\:t')
          .map((__, t) => $(t).text())
          .get()
          .join('')
          .trim()
      )
      .get()
      .filter(Boolean)
      .join('\n');

    return this.parseLineText(paraLines, sourceFileName, 'docx-text');
  }

  /**
   * 解析旧版二进制 .doc
   */
  async parseDoc(buffer: Buffer, sourceFileName?: string): Promise<StudyPlanParseResult> {
    const extractor = new WordExtractor();
    const doc = await extractor.extract(buffer);
    const body = doc.getBody() || '';
    const result = await this.parseText(body, sourceFileName);
    result.parserUsed = 'doc-extractor';
    result.warnings.unshift(
      '旧版 .doc 二进制格式可能丢失多栏表格排版，建议核对下方结果，或优先上传 .docx / .pdf'
    );
    return result;
  }

  /**
   * 解析 PDF：优先使用 pdfjs-dist 坐标布局还原（精准支持 XMUM 三栏/单栏官方培养方案），
   * 若未命中结构化表头则退回到按行聚类的通用文本解析。
   */
  async parsePdf(buffer: Buffer, sourceFileName?: string): Promise<StudyPlanParseResult> {
    // 动态导入 pdfjs legacy ESM build（适配 Node 环境）
    const pdfjsLib = await import('pdfjs-dist/legacy/build/pdf.mjs');
    const data = new Uint8Array(buffer);
    const loadingTask = pdfjsLib.getDocument({
      data,
      useSystemFonts: true,
      verbosity: 0,
    });
    const pdfDoc = await loadingTask.promise;

    const allSemesters: StudyPlanSemester[] = [];
    const warnings: string[] = [];
    let intake: string | undefined;
    const allFallbackLines: string[] = [];

    for (let pageNum = 1; pageNum <= pdfDoc.numPages; pageNum++) {
      const page = await pdfDoc.getPage(pageNum);
      const viewport = page.getViewport({ scale: 1 });
      const textContent = await page.getTextContent();

      const items: PdfTextItem[] = [];
      for (const rawItem of textContent.items) {
        if (!('str' in rawItem)) continue;
        const str = cleanText(rawItem.str);
        if (!str) continue;
        const x = rawItem.transform[4];
        const y = viewport.height - rawItem.transform[5];
        const w = rawItem.width || 0;
        items.push({ str, x, y, w });
      }

      if (items.length === 0) continue;

      // 检测 Intake
      if (!intake) {
        for (const it of items) {
          const found = detectIntake(it.str);
          if (found) {
            intake = found;
            break;
          }
        }
      }

      const pageSemesters = this.extractSemestersFromPdfCoordinates(
        items,
        viewport.width
      );
      if (pageSemesters.length > 0) {
        allSemesters.push(...pageSemesters);
      } else {
        // 收集该页按 y 聚类的行文本供兜底解析
        allFallbackLines.push(...this.groupItemsToLines(items));
      }
    }

    if (allSemesters.length > 0) {
      const merged = this.mergeAndSortSemesters(allSemesters);
      return {
        plan: {
          id: randomId('plan'),
          name: intake
            ? `Study Plan (Intake ${intake})`
            : sourceFileName?.replace(/\.[^.]+$/, '') || 'PDF 培养方案',
          intake,
          importedAt: Date.now(),
          sourceFileName,
          semesters: merged,
        },
        warnings,
        parserUsed: 'pdf-coordinate-layout',
      };
    }

    if (allFallbackLines.length > 0) {
      const fallback = this.parseLineText(
        allFallbackLines.join('\n'),
        sourceFileName,
        'pdf-text-fallback'
      );
      if (intake && !fallback.plan.intake) {
        fallback.plan.intake = intake;
      }
      return fallback;
    }

    throw new Error('未能从 PDF 中提取到文本（若是扫描件图片 PDF，建议截图后以图片方式导入）');
  }

  /**
   * 使用坐标还原 XMUM 多栏 / 单栏 Study Plan PDF 表格
   */
  private extractSemestersFromPdfCoordinates(
    items: PdfTextItem[],
    pageWidth: number
  ): StudyPlanSemester[] {
    const semesters: StudyPlanSemester[] = [];

    // 找到所有 YEAR N 分区标题
    const yearMarkers = items
      .filter((it) => /^YEAR\s*(\d+)$/i.test(it.str))
      .sort((a, b) => a.y - b.y)
      .map((it) => ({
        year: parseInt(it.str.match(/\d+/)![0], 10),
        y: it.y,
      }));

    // 构造纵向 Year 分段；若没有 YEAR 标记则整页作为 1 个分段
    const bands: { year?: number; yStart: number; yEnd: number }[] = [];
    if (yearMarkers.length > 0) {
      for (let i = 0; i < yearMarkers.length; i++) {
        bands.push({
          year: yearMarkers[i].year,
          yStart: yearMarkers[i].y - 2,
          yEnd: i + 1 < yearMarkers.length ? yearMarkers[i + 1].y - 2 : Infinity,
        });
      }
    } else {
      bands.push({ yStart: -Infinity, yEnd: Infinity });
    }

    for (const band of bands) {
      const bandItems = items.filter((it) => it.y >= band.yStart && it.y < band.yEnd);
      if (bandItems.length === 0) continue;

      // 定位本 Year 段内的列头（"Name of Course"），有几个列头就有几个横向并排学期块
      const nameHeaders = bandItems
        .filter((it) => /^Name\s+of\s+Course$/i.test(it.str))
        .sort((a, b) => a.x - b.x);

      if (nameHeaders.length === 0) continue;

      // 同样定位 Code / Classification / Credit 表头
      const headerY = nameHeaders[0].y;
      const headerWindow = bandItems.filter((it) => Math.abs(it.y - headerY) <= 10);
      const codeHeaders = headerWindow
        .filter((it) => /^Code\s+of/i.test(it.str))
        .sort((a, b) => a.x - b.x);
      const classHeaders = headerWindow
        .filter((it) => /^Classification$/i.test(it.str))
        .sort((a, b) => a.x - b.x);
      const creditHeaders = headerWindow
        .filter((it) => /^Credit/i.test(it.str))
        .sort((a, b) => a.x - b.x);

      // 定位本段的 SEMESTER 标题行（位于 headerY 上方不远处）
      const semHeaderItems = bandItems
        .filter((it) => /SEMESTER\s*\d+/i.test(it.str) && it.y < headerY)
        .sort((a, b) => a.x - b.x);

      // 计算每个横向学期块的左右边界
      const blocks = nameHeaders.map((nh, idx) => {
        const ch = codeHeaders[idx];
        const clh = classHeaders[idx];
        const crh = creditHeaders[idx];

        // 左边界：首块为 0，其余取前一块 Credit 列右侧留白处
        const prevCredit = idx > 0 ? creditHeaders[idx - 1] : undefined;
        const xMin = idx === 0
          ? 0
          : prevCredit
          ? prevCredit.x + Math.max(prevCredit.w, 12) + 4
          : (nameHeaders[idx - 1].x + nh.x) / 2;

        // 右边界：末块为页宽（或略宽于 Credit 列），其余取当前块 Credit 列右侧
        const xMax =
          idx === nameHeaders.length - 1
            ? crh
              ? Math.min(pageWidth, crh.x + Math.max(crh.w, 16) + 28)
              : pageWidth
            : crh
            ? crh.x + Math.max(crh.w, 12) + 4
            : (nh.x + nameHeaders[idx + 1].x) / 2;

        return {
          idx,
          xMin,
          xMax,
          headerBottomY: headerY + 5,
          codeX: ch ? ch.x - 5 : xMin + (xMax - xMin) * 0.45,
          classX: clh ? clh.x - 4 : xMin + (xMax - xMin) * 0.62,
          creditX: crh ? crh.x - 4 : xMin + (xMax - xMin) * 0.85,
        };
      });

      for (const block of blocks) {
        // 找到落在这个横向块里的 SEMESTER 标题
        const matchingSemHeader = semHeaderItems.find(
          (sh) => sh.x + sh.w / 2 >= block.xMin && sh.x + sh.w / 2 < block.xMax
        );
        const parsedHeader = matchingSemHeader
          ? parseSemesterHeader(matchingSemHeader.str)
          : null;

        // 取出块内数据区元素
        const blockItems = bandItems
          .filter(
            (it) =>
              it.y > block.headerBottomY &&
              it.x >= block.xMin - 2 &&
              it.x < block.xMax
          )
          .sort((a, b) => a.y - b.y || a.x - b.x);

        if (blockItems.length === 0) continue;

        // 找 TOTAL CREDIT VALUE 行作为底部边界
        const totalMarker = blockItems.find((it) => /TOTAL\s+CREDIT/i.test(it.str));
        const bottomY = totalMarker ? totalMarker.y - 3 : Infinity;
        let totalCredits: number | undefined;
        if (totalMarker) {
          const totalNum = blockItems.find(
            (it) =>
              Math.abs(it.y - totalMarker.y) <= 4 &&
              it.x >= block.creditX - 4 &&
              /^\d+(?:\.\d+)?$/.test(it.str)
          );
          if (totalNum) totalCredits = parseFloat(totalNum.str);
        }

        const bodyItems = blockItems.filter((it) => it.y < bottomY);

        // 找选修分组横幅（如 "Student to choose 2 out of 3 courses (7 credits):"）
        // 某些情况下横幅可能被拆成相邻的几个文本片段，先按 y 聚合同行判断
        const electiveBanners: { y: number; group: StudyPlanElectiveGroup }[] = [];
        const bannerItemSet = new Set<PdfTextItem>();
        const yRows = this.clusterByY(bodyItems, 3.5);
        for (const row of yRows) {
          const joined = row.map((r) => r.str).join(' ');
          const banner = parseElectiveBanner(joined);
          if (banner) {
            electiveBanners.push({
              y: row[0].y,
              group: {
                id: randomId('eg'),
                ruleText: banner.ruleText,
                pickCount: banner.pickCount,
                targetCredits: banner.targetCredits,
              },
            });
            for (const r of row) bannerItemSet.add(r);
          }
        }

        // 过滤掉横幅元素，提取 Credit 列数字作为每一门课的垂直锚点
        const contentItems = bodyItems.filter((it) => !bannerItemSet.has(it));
        const creditAnchors = contentItems
          .filter(
            (it) =>
              it.x >= block.creditX &&
              /^\d+(?:\.\d+)?$/.test(it.str) &&
              parseFloat(it.str) > 0 &&
              parseFloat(it.str) <= 15
          )
          .sort((a, b) => a.y - b.y);

        if (creditAnchors.length === 0) continue;

        const rowBuckets = creditAnchors.map((anchor) => ({
          anchorY: anchor.y,
          credits: parseFloat(anchor.str),
          names: [] as PdfTextItem[],
          codes: [] as PdfTextItem[],
          classes: [] as PdfTextItem[],
        }));

        // 将 Name / Code / Classification 元素归属到最近且未跨选修横幅的锚点行
        for (const it of contentItems) {
          if (it.x >= block.creditX) continue; // 跳过 credit 锚点自身

          let bestIdx = -1;
          let bestDist = Infinity;
          for (let i = 0; i < rowBuckets.length; i++) {
            const anchorY = rowBuckets[i].anchorY;
            // 不能跨过选修横幅
            const crossesBanner = electiveBanners.some(
              (b) => (it.y < b.y && anchorY > b.y) || (it.y > b.y && anchorY < b.y)
            );
            if (crossesBanner) continue;

            const dist = Math.abs(it.y - anchorY);
            if (dist < bestDist) {
              bestDist = dist;
              bestIdx = i;
            }
          }

          if (bestIdx === -1 || bestDist > 30) continue;

          if (it.x < block.codeX) {
            rowBuckets[bestIdx].names.push(it);
          } else if (it.x < block.classX) {
            rowBuckets[bestIdx].codes.push(it);
          } else {
            rowBuckets[bestIdx].classes.push(it);
          }
        }

        const courses: StudyPlanCourse[] = [];
        for (const bucket of rowBuckets) {
          const nameStr = bucket.names
            .sort((a, b) => a.y - b.y || a.x - b.x)
            .map((t) => t.str)
            .join(' ');
          const codeStr = bucket.codes
            .sort((a, b) => a.y - b.y || a.x - b.x)
            .map((t) => t.str)
            .join(' ');
          const classStr = bucket.classes
            .sort((a, b) => a.y - b.y || a.x - b.x)
            .map((t) => t.str)
            .join(' ');

          if (!nameStr.trim()) continue;

          // 判断此课程是否在某个选修横幅之下
          let activeGroupId: string | undefined;
          for (const banner of electiveBanners) {
            if (bucket.anchorY > banner.y) {
              activeGroupId = banner.group.id;
            }
          }

          courses.push(
            buildCourse({
              courseName: nameStr,
              courseCode: codeStr,
              classification: classStr || undefined,
              credits: bucket.credits,
              electiveGroupId: activeGroupId,
            })
          );
        }

        if (courses.length === 0) continue;

        const semesterCode = parsedHeader?.semesterCode || '';
        const semIndex = parsedHeader?.semesterIndex ?? block.idx + 1;
        const yearPrefix = band.year ? `Year ${band.year} · ` : '';
        const label = semesterCode
          ? `${yearPrefix}Semester ${semIndex} (${formatSemesterLabel(semesterCode)})`
          : parsedHeader?.label || `${yearPrefix}Semester ${semIndex}`;

        semesters.push({
          id: randomId('sem'),
          semesterCode,
          label,
          year: band.year,
          semesterIndex: semIndex,
          courses,
          electiveGroups: electiveBanners.map((b) => b.group),
          totalCredits,
        });
      }
    }

    return semesters;
  }

  /**
   * 图片 OCR 解析（支持单学期截图、横向 2~3 学期 / 整学年截图、纵向多学年甚至整页 4 年培养方案截图）：
   * 1) 使用 sharp 自动放大并灰度归一化提升小字清晰度；
   * 2) 优先走 PSM 11 布局坐标引擎：自动检测横向/纵向多个学期表格块，按列还原课程名/课号/类别/选修组，
   *    对 PSM 11 偶发漏检的孤立单数字学分格，精准微裁剪并用白名单数字 OCR 补全；
   * 3) 若未命中结构化多栏表头（例如极简截图或无表头截图），回退到 PSM 4 单栏表格识别。
   */
  async parseImage(buffer: Buffer, sourceFileName?: string): Promise<StudyPlanParseResult> {
    const worker = await this.getOcrWorker('eng');
    const warnings: string[] = [];

    // 1) 图像预处理：适度放大到清晰字号 + 灰度归一化
    const meta = await sharp(buffer).metadata();
    const origW = meta.width || 1000;
    const origH = meta.height || 600;
    let scale = 1;
    if (origW < 900) scale = 2.5;
    else if (origW < 1800) scale = 2;
    else if (origW > 3400) scale = 3200 / origW;

    const scaledW = Math.max(1, Math.round(origW * scale));
    const scaledH = Math.max(1, Math.round(origH * scale));
    const preprocessedBuf = await sharp(buffer)
      .resize(scaledW, scaledH)
      .grayscale()
      .normalize()
      .png()
      .toBuffer();

    // 2) 优先执行结构化多学期坐标布局识别（PSM 11 + 缺学分格微裁剪补救）
    let parsed: StudyPlanParseResult | null = null;
    try {
      await worker.setParameters({
        tessedit_pageseg_mode: Tesseract.PSM.SPARSE_TEXT,
        tessedit_char_whitelist: '',
      });
      const res11 = await worker.recognize(preprocessedBuf);
      // 用 words 而非 Tesseract 预合并的 lines 重建单元格文本段：
      // 当课程名很长（如 "Object-Oriented Programming- C++" / "Principles of Database System"）
      // 紧贴课号列时，Tesseract lines 会把「课程名 + 课号」误粘成一行；按水平词间距切分可彻底避免跨列粘连！
      const lineItems: PdfTextItem[] = this.buildCellSegmentsFromWords(res11.data.words || []);

      const layoutResult = await this.extractSemestersFromImageLayout({
        items: lineItems,
        imageBuffer: preprocessedBuf,
        imageWidth: scaledW,
        imageHeight: scaledH,
        worker,
        sourceFileName,
      });

      if (layoutResult && layoutResult.plan.semesters.length > 0) {
        parsed = layoutResult;
      }
    } catch {
      // 布局解析异常时优雅降级到单栏 PSM 4
    } finally {
      // 确保白名单重置，避免污染后续请求
      await worker.setParameters({ tessedit_char_whitelist: '' });
    }

    // 3) 单栏 / 无表头兜底：若布局引擎未识别到任何学期（或仅 1 学期且课程过少），尝试 PSM 4
    const layoutCourseCount = parsed
      ? parsed.plan.semesters.reduce((sum, s) => sum + s.courses.length, 0)
      : 0;

    if (!parsed || (parsed.plan.semesters.length === 1 && layoutCourseCount <= 1)) {
      await worker.setParameters({
        tessedit_pageseg_mode: Tesseract.PSM.SINGLE_COLUMN,
        tessedit_char_whitelist: '',
      });
      // 对原生低分辨率单学期图，直接跑原图与预处理图择优
      const res4 = await worker.recognize(origW < 700 ? buffer : preprocessedBuf);
      try {
        const candidate4 = this.parseLineText(res4.data.text, sourceFileName, 'image-ocr-psm4');
        const psm4Count = candidate4.plan.semesters.reduce((sum, s) => sum + s.courses.length, 0);
        if (psm4Count > layoutCourseCount) {
          parsed = candidate4;
        }
      } catch {
        // keep previous parsed if any
      }
    }

    if (!parsed) {
      throw new Error(
        '图片未能识别出有效课程，建议确保截图清晰完整（支持单学期、多学期或整学年截图），或直接上传原始 PDF / Excel / CSV 文件'
      );
    }

    warnings.push('图片 OCR 结果可能存在个别字符误差，请在下方预览表中核对课程代码与学分后再保存');
    parsed.warnings.push(...warnings);
    return parsed;
  }

  /**
   * 面向多学期/整学年/整页截图的坐标布局解析器：
   * - 按 "Name of Course" 表头行自动切分纵向 Year 分段与横向 1~3 个学期块
   * - 同时用 Code 列与 Credit 列构造行锚点（解决 PSM 11 漏掉单数字学分的问题）
   * - 对缺失学分的课程行，精准裁剪对应学分小格并用数字白名单 PSM 7 补全
   */
  private async extractSemestersFromImageLayout(params: {
    items: PdfTextItem[];
    imageBuffer: Buffer;
    imageWidth: number;
    imageHeight: number;
    worker: Tesseract.Worker;
    sourceFileName?: string;
  }): Promise<StudyPlanParseResult | null> {
    const { items, imageBuffer, imageWidth, imageHeight, worker, sourceFileName } = params;
    if (items.length === 0) return null;

    let intake: string | undefined;
    for (const it of items) {
      const found = detectIntake(it.str);
      if (found) {
        intake = found;
        break;
      }
    }

    // 找到所有 "Name of Course" 表头（兼容轻微 OCR 拼写误差）
    const allNameHeaders = items
      .filter((it) => /Name\s+of\s+Cou/i.test(it.str) || /^Course\s+Name$/i.test(it.str))
      .sort((a, b) => a.y - b.y || a.x - b.x);

    if (allNameHeaders.length === 0) return null;

    // 把 y 坐标相近的 "Name of Course" 聚类为一条横向表头带（每个 Year 一条带）
    const headerBands: PdfTextItem[][] = [];
    for (const nh of allNameHeaders) {
      const bandTol = Math.max(18, (nh.h || 16) * 1.5);
      const lastBand = headerBands[headerBands.length - 1];
      if (lastBand && Math.abs(lastBand[0].y - nh.y) <= bandTol) {
        lastBand.push(nh);
      } else {
        headerBands.push([nh]);
      }
    }

    const semesters: StudyPlanSemester[] = [];
    const pendingCreditRescues: {
      course: StudyPlanCourse;
      crop: { left: number; top: number; width: number; height: number };
    }[] = [];

    for (let bandIdx = 0; bandIdx < headerBands.length; bandIdx++) {
      const nameHeaders = [...headerBands[bandIdx]].sort((a, b) => a.x - b.x);
      const headerY = nameHeaders[0].y;
      const lineH = Math.max(14, nameHeaders[0].h || 18);

      // 纵向区间：从上一个表头带下方（或顶部）到下一个表头带上方（略高于 SEMESTER/YEAR 行）
      const nextHeaderY =
        bandIdx + 1 < headerBands.length ? headerBands[bandIdx + 1][0].y : imageHeight + 100;
      const bandHeaderSearchTop =
        bandIdx === 0 ? 0 : Math.max(0, headerY - lineH * 8);
      const bandBodyBottom =
        bandIdx + 1 < headerBands.length ? nextHeaderY - lineH * 4.5 : imageHeight;

      // 查找本段的 YEAR N 标记
      let bandYear: number | undefined;
      const yearMarker = items.find(
        (it) =>
          it.y >= bandHeaderSearchTop &&
          it.y < headerY - lineH * 1.2 &&
          /^(?:YEAR|VEAR)\s*(\d)$/i.test(it.str)
      );
      if (yearMarker) {
        const ym = yearMarker.str.match(/\d/);
        if (ym) bandYear = parseInt(ym[0], 10);
      }

      // 收集同表头行附近的 Code / Classification / Credit 表头
      const headerWindow = items.filter(
        (it) => Math.abs(it.y - headerY) <= lineH * 2.2
      );
      const codeHeaders = headerWindow
        .filter((it) => /^Code\s+of/i.test(it.str) || /^ode\s+of/i.test(it.str))
        .sort((a, b) => a.x - b.x);
      const classHeaders = headerWindow
        .filter((it) => /Classif/i.test(it.str))
        .sort((a, b) => a.x - b.x);
      const creditHeaders = headerWindow
        .filter((it) => /^Credit/i.test(it.str))
        .sort((a, b) => a.x - b.x);

      // 收集本段的 SEMESTER 标题行（位于 headerY 上方）
      const semHeaderItems = items
        .filter(
          (it) =>
            it.y >= bandHeaderSearchTop &&
            it.y < headerY - lineH * 0.5 &&
            /SEMESTER\s*\d+/i.test(it.str)
        )
        .sort((a, b) => a.x - b.x);

      // 估算单个横向学期块宽度
      let typicalBlockSpan = imageWidth / nameHeaders.length;
      if (nameHeaders.length >= 2) {
        const diffs: number[] = [];
        for (let i = 1; i < nameHeaders.length; i++) {
          diffs.push(nameHeaders[i].x - nameHeaders[i - 1].x);
        }
        diffs.sort((a, b) => a - b);
        typicalBlockSpan = diffs[Math.floor(diffs.length / 2)];
      }

      // 为每个横向学期块匹配专属的 Code / Classification / Credit 表头
      const rawBlocks = nameHeaders.map((nh, idx) => {
        const expectedCodeX = nh.x + typicalBlockSpan * 0.36;
        const expectedClassX = nh.x + typicalBlockSpan * 0.52;
        const expectedCreditX = nh.x + typicalBlockSpan * 0.77;
        const tol = typicalBlockSpan * 0.16;

        const pickClosest = (list: PdfTextItem[], targetX: number): PdfTextItem | undefined => {
          let best: PdfTextItem | undefined;
          let bestDist = tol;
          for (const h of list) {
            const d = Math.abs(h.x - targetX);
            if (d < bestDist) {
              bestDist = d;
              best = h;
            }
          }
          return best;
        };

        return {
          idx,
          nh,
          ch: pickClosest(codeHeaders, expectedCodeX),
          clh: pickClosest(classHeaders, expectedClassX),
          crh: pickClosest(creditHeaders, expectedCreditX),
        };
      });

      const blocks = rawBlocks.map((rb, idx) => {
        const prev = idx > 0 ? rawBlocks[idx - 1] : undefined;
        const xMin =
          idx === 0
            ? 0
            : prev?.crh
            ? Math.round(prev.crh.x + prev.crh.w + typicalBlockSpan * 0.03)
            : Math.round(rb.nh.x - typicalBlockSpan * 0.11);

        const next = idx + 1 < rawBlocks.length ? rawBlocks[idx + 1] : undefined;
        const xMax =
          idx === rawBlocks.length - 1
            ? rb.crh
              ? Math.min(imageWidth, Math.round(rb.crh.x + rb.crh.w + typicalBlockSpan * 0.1))
              : imageWidth
            : rb.crh
            ? Math.round(rb.crh.x + rb.crh.w + typicalBlockSpan * 0.03)
            : Math.round(next!.nh.x - typicalBlockSpan * 0.11);

        const blockW = Math.max(100, xMax - xMin);
        return {
          ...rb,
          xMin,
          xMax,
          blockW,
          headerBottomY: headerY + lineH * 1.4,
          codeX: rb.ch ? Math.round(rb.ch.x - blockW * 0.04) : Math.round(xMin + blockW * 0.45),
          classX: rb.clh ? Math.round(rb.clh.x - blockW * 0.025) : Math.round(xMin + blockW * 0.62),
          creditX: rb.crh ? Math.round(rb.crh.x - blockW * 0.025) : Math.round(xMin + blockW * 0.85),
        };
      });

      for (const block of blocks) {
        const matchingSemHeader = semHeaderItems.find(
          (sh) => sh.x + sh.w / 2 >= block.xMin && sh.x + sh.w / 2 < block.xMax
        );
        const parsedHeader = matchingSemHeader
          ? parseSemesterHeader(matchingSemHeader.str)
          : null;

        const blockItems = items
          .filter(
            (it) =>
              it.y > block.headerBottomY &&
              it.y < bandBodyBottom &&
              it.x >= block.xMin - 4 &&
              it.x < block.xMax
          )
          .sort((a, b) => a.y - b.y || a.x - b.x);

        if (blockItems.length === 0) continue;

        // 找块底部的 TOTAL CREDIT VALUE（严格位于表头下方）
        const totalMarker = blockItems.find((it) => /TOTAL\s+CREDIT/i.test(it.str));
        const bottomY = totalMarker ? totalMarker.y - lineH * 0.6 : bandBodyBottom;
        let totalCredits: number | undefined;
        if (totalMarker) {
          const totalNum = blockItems.find(
            (it) =>
              Math.abs(it.y - totalMarker.y) <= lineH * 1.2 &&
              it.x >= block.creditX - 10 &&
              /^\d+(?:\.\d+)?$/.test(it.str)
          );
          if (totalNum) totalCredits = parseFloat(totalNum.str);
        }

        const bodyItems = blockItems.filter((it) => it.y < bottomY);

        // 找选修横幅（按 y 聚合同行判断）
        const electiveBanners: { y: number; group: StudyPlanElectiveGroup }[] = [];
        const bannerItemSet = new Set<PdfTextItem>();
        const yRows = this.clusterByY(bodyItems, lineH * 0.7);
        for (const row of yRows) {
          const joined = row.map((r) => r.str).join(' ');
          const banner = parseElectiveBanner(joined);
          if (banner) {
            electiveBanners.push({
              y: row[0].y,
              group: {
                id: randomId('eg'),
                ruleText: banner.ruleText,
                pickCount: banner.pickCount,
                targetCredits: banner.targetCredits,
              },
            });
            for (const r of row) bannerItemSet.add(r);
          }
        }

        const contentItems = bodyItems.filter(
          (it) => !bannerItemSet.has(it) && !isSummaryOrHeaderNoise(it.str)
        );

        // 关键：同时使用 Credit 列项 和 Code 列项 构建行锚点，避免漏掉缺失孤立单数字的行
        const creditItems = contentItems.filter(
          (it) =>
            it.x >= block.creditX &&
            /^\d+(?:\.\d+)?$/.test(it.str) &&
            parseFloat(it.str) > 0 &&
            parseFloat(it.str) <= 15
        );
        const codeItems = contentItems.filter(
          (it) =>
            it.x >= block.codeX &&
            it.x < block.classX &&
            /[A-Z0-9]{2,}/i.test(it.str)
        );

        // 先把属于同一多行课号（如 MPU1.1-I / + MPU3182）的相邻 codeItems 聚成一个锚点
        const anchorMergeTol = lineH * 1.5;
        interface ImageRowBucket {
          anchorY: number;
          credits?: number;
          names: PdfTextItem[];
          codes: PdfTextItem[];
          classes: PdfTextItem[];
        }
        const rowBuckets: ImageRowBucket[] = [];

        const addToOrCreateAnchor = (
          y: number,
          opts: { credit?: number; codeItem?: PdfTextItem }
        ) => {
          // 寻找最近且不跨越选修横幅的已有锚点
          let match: ImageRowBucket | undefined;
          let bestDist = anchorMergeTol;
          for (const b of rowBuckets) {
            const crossesBanner = electiveBanners.some(
              (eb) => (y < eb.y && b.anchorY > eb.y) || (y > eb.y && b.anchorY < eb.y)
            );
            if (crossesBanner) continue;
            const d = Math.abs(b.anchorY - y);
            // 两条独立的课程代码（各自都包含数字课号，且不以 / 结尾）不应被误合并
            if (
              opts.codeItem &&
              b.codes.length > 0 &&
              !/\/$/.test(b.codes[b.codes.length - 1].str) &&
              b.credits === undefined &&
              d > lineH * 1.1
            ) {
              continue;
            }
            if (d <= bestDist) {
              bestDist = d;
              match = b;
            }
          }

          if (match) {
            if (opts.credit !== undefined) {
              match.credits = opts.credit;
              match.anchorY = y;
            }
            if (opts.codeItem) match.codes.push(opts.codeItem);
          } else {
            rowBuckets.push({
              anchorY: y,
              credits: opts.credit,
              names: [],
              codes: opts.codeItem ? [opts.codeItem] : [],
              classes: [],
            });
          }
        };

        for (const cr of creditItems.sort((a, b) => a.y - b.y)) {
          addToOrCreateAnchor(cr.y, { credit: parseFloat(cr.str) });
        }
        const sortedCodeItems = [...codeItems].sort((a, b) => a.y - b.y);
        for (let ci = 0; ci < sortedCodeItems.length; ci++) {
          const co = sortedCodeItems[ci];
          // 若上一条 codeItem 以 "/" 结尾（如 "MPU1.1-I /" + "MPU3182"、"MPU2.1/" + "MPU2.2"），
          // 强制并入上一条所在的锚点，避免把同一门课的多选一代码拆成两门课
          if (ci > 0 && /\/\s*$/.test(sortedCodeItems[ci - 1].str)) {
            const prevCo = sortedCodeItems[ci - 1];
            const prevBucket = rowBuckets.find((b) => b.codes.includes(prevCo));
            if (prevBucket && Math.abs(co.y - prevCo.y) <= lineH * 3.5) {
              prevBucket.codes.push(co);
              continue;
            }
          }
          addToOrCreateAnchor(co.y, { codeItem: co });
        }

        if (rowBuckets.length === 0) continue;
        rowBuckets.sort((a, b) => a.anchorY - b.anchorY);

        // 将 Name 和 Classification 元素归属到最近且不跨选修横幅的行锚点
        const maxAssignDist = lineH * 3.2;
        for (const it of contentItems) {
          if (it.x >= block.creditX) continue;
          if (it.x >= block.codeX && it.x < block.classX) continue; // codeItems 已归属

          let bestIdx = -1;
          let bestDist = maxAssignDist;
          for (let i = 0; i < rowBuckets.length; i++) {
            const anchorY = rowBuckets[i].anchorY;
            const crossesBanner = electiveBanners.some(
              (eb) => (it.y < eb.y && anchorY > eb.y) || (it.y > eb.y && anchorY < eb.y)
            );
            if (crossesBanner) continue;
            const d = Math.abs(it.y - anchorY);
            if (d < bestDist) {
              bestDist = d;
              bestIdx = i;
            }
          }
          if (bestIdx === -1) continue;

          if (it.x < block.codeX) {
            rowBuckets[bestIdx].names.push(it);
          } else {
            rowBuckets[bestIdx].classes.push(it);
          }
        }

        const courses: StudyPlanCourse[] = [];
        for (const bucket of rowBuckets) {
          const nameStr = bucket.names
            .sort((a, b) => a.y - b.y || a.x - b.x)
            .map((t) => t.str)
            .join(' ');
          const codeStr = bucket.codes
            .sort((a, b) => a.y - b.y || a.x - b.x)
            .map((t) => t.str)
            .join(' ');
          const classStr = bucket.classes
            .sort((a, b) => a.y - b.y || a.x - b.x)
            .map((t) => t.str)
            .join(' ');

          if (!nameStr.trim()) continue;

          let activeGroupId: string | undefined;
          for (const banner of electiveBanners) {
            if (bucket.anchorY > banner.y) {
              activeGroupId = banner.group.id;
            }
          }

          const course = buildCourse({
            courseName: nameStr,
            courseCode: codeStr,
            classification: classStr || undefined,
            credits: bucket.credits ?? 0,
            electiveGroupId: activeGroupId,
          });
          courses.push(course);

          // 若该行缺少学分，登记微裁剪任务用数字白名单 OCR 补齐
          if (bucket.credits === undefined) {
            const cropLeft = block.crh
              ? Math.max(0, Math.round(block.crh.x + 3))
              : Math.max(0, Math.round(block.creditX + 6));
            const cropRight = block.crh
              ? Math.min(imageWidth, Math.round(block.crh.x + block.crh.w - 2))
              : Math.min(imageWidth, Math.round(block.xMax - 6));
            const cropW = Math.max(20, cropRight - cropLeft);
            const halfH = Math.round(lineH * 1.15);
            const cropTop = Math.max(0, Math.round(bucket.anchorY - halfH));
            const cropH = Math.min(imageHeight - cropTop, halfH * 2);

            if (cropW >= 12 && cropH >= 12) {
              pendingCreditRescues.push({
                course,
                crop: { left: cropLeft, top: cropTop, width: cropW, height: cropH },
              });
            }
          }
        }

        if (courses.length === 0) continue;

        const semesterCode = parsedHeader?.semesterCode || '';
        const semIndex = parsedHeader?.semesterIndex ?? block.idx + 1;
        const yearPrefix = bandYear ? `Year ${bandYear} · ` : '';
        const label = semesterCode
          ? `${yearPrefix}Semester ${semIndex} (${formatSemesterLabel(semesterCode)})`
          : parsedHeader?.label || `${yearPrefix}Semester ${semIndex}`;

        semesters.push({
          id: randomId('sem'),
          semesterCode,
          label,
          year: bandYear,
          semesterIndex: semIndex,
          courses,
          electiveGroups: electiveBanners.map((b) => b.group),
          totalCredits,
        });
      }
    }

    // 批量执行缺失学分小格的微裁剪数字 OCR（约 10~20ms/格）
    if (pendingCreditRescues.length > 0) {
      await worker.setParameters({
        tessedit_pageseg_mode: Tesseract.PSM.SINGLE_LINE,
        tessedit_char_whitelist: '0123456789.',
      });

      for (const task of pendingCreditRescues) {
        try {
          const cellBuf = await sharp(imageBuffer)
            .extract(task.crop)
            .resize(task.crop.width * 2)
            .extend({
              top: 12,
              bottom: 12,
              left: 12,
              right: 12,
              background: { r: 255, g: 255, b: 255 },
            })
            .png()
            .toBuffer();
          const cellRes = await worker.recognize(cellBuf);
          const numMatch = cellRes.data.text.trim().match(/\d+(?:\.\d+)?/);
          if (numMatch) {
            const val = parseFloat(numMatch[0]);
            if (val > 0 && val <= 15) {
              task.course.credits = val;
            }
          }
        } catch {
          // ignore individual crop failure
        }
      }

      // 恢复默认参数
      await worker.setParameters({ tessedit_char_whitelist: '' });
    }

    // 过滤掉学分仍为 0 的误识别噪点行，并清理空学期
    const cleanedSemesters = this.mergeAndSortSemesters(
      semesters
        .map((sem) => ({
          ...sem,
          courses: sem.courses.filter((c) => c.credits > 0),
        }))
        .filter((sem) => sem.courses.length > 0)
    );

    if (cleanedSemesters.length === 0) return null;

    return {
      plan: {
        id: randomId('plan'),
        name: intake
          ? `Study Plan (Intake ${intake})`
          : sourceFileName?.replace(/\.[^.]+$/, '') || '图片培养方案',
        intake,
        importedAt: Date.now(),
        sourceFileName,
        semesters: cleanedSemesters,
      },
      warnings: [],
      parserUsed:
        cleanedSemesters.length > 1
          ? 'image-ocr-multi-semester-layout'
          : 'image-ocr-table-layout',
    };
  }

  /**
   * 将 Tesseract 识别出的单个 words 按同一行聚合并在明显列间距处切分，
   * 避免长课程名与右侧课程代码列粘连到同一个文本项中。
   */
  private buildCellSegmentsFromWords(words: Tesseract.Word[]): PdfTextItem[] {
    const valid = words
      .map((w) => ({
        str: cleanText(w.text),
        x0: w.bbox.x0,
        x1: w.bbox.x1,
        y: (w.bbox.y0 + w.bbox.y1) / 2,
        h: Math.max(8, w.bbox.y1 - w.bbox.y0),
      }))
      .filter((w) => w.str.length > 0 && !/^[|_=—–\-]+$/.test(w.str));

    if (valid.length === 0) return [];

    // 先按 y 坐标聚成水平行
    valid.sort((a, b) => a.y - b.y || a.x0 - b.x0);
    const rows: (typeof valid)[] = [];
    for (const w of valid) {
      const last = rows[rows.length - 1];
      if (last) {
        const refH = last[0].h;
        if (Math.abs(last[0].y - w.y) <= Math.max(8, refH * 0.65)) {
          last.push(w);
          continue;
        }
      }
      rows.push([w]);
    }

    const segments: PdfTextItem[] = [];
    for (const row of rows) {
      row.sort((a, b) => a.x0 - b.x0);
      let curWords = [row[0]];

      const flush = () => {
        const str = curWords.map((cw) => cw.str).join(' ').trim();
        if (!str) return;
        const x0 = curWords[0].x0;
        const x1 = curWords[curWords.length - 1].x1;
        const avgY =
          curWords.reduce((s, cw) => s + cw.y, 0) / curWords.length;
        const maxH = Math.max(...curWords.map((cw) => cw.h));
        segments.push({
          str,
          x: x0,
          y: avgY,
          w: Math.max(1, x1 - x0),
          h: maxH,
        });
      };

      for (let i = 1; i < row.length; i++) {
        const prev = curWords[curWords.length - 1];
        const cur = row[i];
        const gap = cur.x0 - prev.x1;
        const avgH = (prev.h + cur.h) / 2;
        // 单元格内部词间距通常 < 0.7 * 字高；跨列间距明显更大，在此切开！
        // 同时若当前词看起来像课程代码（如 CST / BSC / MPU）且左侧有较大空隙（>= 0.75 * 字高）也切开
        const looksLikeCodeStart =
          /^(?:CST|BSC|MPU|CSC|EEE|SWE|AIT|MAT|ACC|FIN|MGT|ECO|ENG|CHN|GEN|IND|BUS|LAW|MED|PHY|CHE|BIO)\d*$/i.test(
            cur.str
          );
        const splitGap = looksLikeCodeStart ? avgH * 0.75 : avgH * 1.15;

        if (gap > splitGap) {
          flush();
          curWords = [cur];
        } else {
          curWords.push(cur);
        }
      }
      flush();
    }

    return segments;
  }

  /**
   * 通用 2D 表格矩阵解析（供 Excel / CSV / DOCX / 粘贴 TSV 共用）
   * 同时支持：
   *  - 横向多栏 XMUM 培养方案（多个 "Name of Course" 并排）
   *  - 标准纵向课程表（Name / Code / Credits / Semester 列）
   */
  private parseMatrix(
    matrix: string[][],
    sourceFileName: string | undefined,
    parserTag: string
  ): StudyPlanParseResult {
    const warnings: string[] = [];
    const fullText = matrix.flat().join(' ');
    const intake = detectIntake(fullText);

    // 检查是否存在横向多栏 XMUM 表格（同一行出现 >= 2 次 "Name of Course"）
    const multiHeaderRowIdx = matrix.findIndex((row) => {
      const count = row.filter((c) => /name\s+of\s+course/i.test(c)).length;
      return count >= 2;
    });

    if (multiHeaderRowIdx !== -1) {
      const multiSemesters = this.parseMultiColumnMatrix(matrix);
      if (multiSemesters.length > 0) {
        return {
          plan: {
            id: randomId('plan'),
            name: intake
              ? `Study Plan (Intake ${intake})`
              : sourceFileName?.replace(/\.[^.]+$/, '') || '导入的培养方案',
            intake,
            importedAt: Date.now(),
            sourceFileName,
            semesters: this.mergeAndSortSemesters(multiSemesters),
          },
          warnings,
          parserUsed: `${parserTag}-multicolumn`,
        };
      }
    }

    // 标准纵向表格解析
    const semesters = this.parseVerticalMatrix(matrix);
    return {
      plan: {
        id: randomId('plan'),
        name: intake
          ? `Study Plan (Intake ${intake})`
          : sourceFileName?.replace(/\.[^.]+$/, '') || '导入的培养方案',
        intake,
        importedAt: Date.now(),
        sourceFileName,
        semesters: this.mergeAndSortSemesters(semesters),
      },
      warnings,
      parserUsed: `${parserTag}-vertical`,
    };
  }

  /**
   * 解析横向多栏 2D 矩阵（例如 XMUM 官方 Excel / Word 培养方案）
   */
  private parseMultiColumnMatrix(matrix: string[][]): StudyPlanSemester[] {
    const semesters: StudyPlanSemester[] = [];
    let currentYear: number | undefined;

    // 找出所有包含 "Name of Course" 的表头行，作为每个 Year 段的起点
    const headerRows: number[] = [];
    for (let r = 0; r < matrix.length; r++) {
      if (matrix[r].some((c) => /name\s+of\s+course/i.test(c))) {
        headerRows.push(r);
      }
    }

    for (let h = 0; h < headerRows.length; h++) {
      const headerRowIdx = headerRows[h];
      const nextHeaderRowIdx = h + 1 < headerRows.length ? headerRows[h + 1] : matrix.length;

      // 往上最多找 3 行确定 YEAR N 和 SEMESTER 标题
      for (let back = Math.max(0, headerRowIdx - 3); back < headerRowIdx; back++) {
        const yrCell = matrix[back].find((c) => /^YEAR\s*(\d+)$/i.test(c));
        if (yrCell) currentYear = parseInt(yrCell.match(/\d+/)![0], 10);
      }

      const headerRow = matrix[headerRowIdx];
      const nameColIndices: number[] = [];
      headerRow.forEach((cell, colIdx) => {
        if (/name\s+of\s+course/i.test(cell)) nameColIndices.push(colIdx);
      });

      for (let b = 0; b < nameColIndices.length; b++) {
        const startCol = nameColIndices[b];
        const endCol = b + 1 < nameColIndices.length ? nameColIndices[b + 1] : headerRow.length;

        // 定位子列索引
        let codeCol = startCol + 1;
        let classCol = startCol + 2;
        let creditCol = startCol + 3;
        for (let c = startCol; c < endCol; c++) {
          if (/code\s+of/i.test(headerRow[c])) codeCol = c;
          else if (/classif/i.test(headerRow[c])) classCol = c;
          else if (/credit/i.test(headerRow[c])) creditCol = c;
        }

        // 查找上方 SEMESTER 标题
        let semHeader: ReturnType<typeof parseSemesterHeader> = null;
        for (let back = Math.max(0, headerRowIdx - 2); back < headerRowIdx; back++) {
          const sliceText = matrix[back].slice(startCol, endCol).filter(Boolean).join(' ');
          const parsed = parseSemesterHeader(sliceText);
          if (parsed) {
            semHeader = parsed;
            break;
          }
        }

        const courses: StudyPlanCourse[] = [];
        const electiveGroups: StudyPlanElectiveGroup[] = [];
        let activeGroupId: string | undefined;
        let totalCredits: number | undefined;

        for (let r = headerRowIdx + 1; r < nextHeaderRowIdx; r++) {
          const row = matrix[r];
          const slice = row.slice(startCol, endCol);
          const joined = slice.filter(Boolean).join(' ');
          if (!joined) continue;
          if (/^YEAR\s*\d+$/i.test(joined)) break;

          if (/TOTAL\s+CREDIT/i.test(joined)) {
            const cr = parseFloat(row[creditCol] || '');
            if (!isNaN(cr)) totalCredits = cr;
            break;
          }

          const banner = parseElectiveBanner(joined);
          if (banner) {
            const eg: StudyPlanElectiveGroup = {
              id: randomId('eg'),
              ruleText: banner.ruleText,
              pickCount: banner.pickCount,
              targetCredits: banner.targetCredits,
            };
            electiveGroups.push(eg);
            activeGroupId = eg.id;
            continue;
          }

          const name = row[startCol] || '';
          const code = row[codeCol] || '';
          const classification = row[classCol] || '';
          const credits = parseFloat(row[creditCol] || '');

          if (!name || isSummaryOrHeaderNoise(name) || isNaN(credits) || credits <= 0) continue;

          courses.push(
            buildCourse({
              courseName: name,
              courseCode: code,
              classification: classification || undefined,
              credits,
              electiveGroupId: activeGroupId,
            })
          );
        }

        if (courses.length === 0) continue;
        const semCode = semHeader?.semesterCode || '';
        const semIdx = semHeader?.semesterIndex ?? b + 1;
        const yearPrefix = currentYear ? `Year ${currentYear} · ` : '';
        semesters.push({
          id: randomId('sem'),
          semesterCode: semCode,
          label: semCode
            ? `${yearPrefix}Semester ${semIdx} (${formatSemesterLabel(semCode)})`
            : semHeader?.label || `${yearPrefix}Semester ${semIdx}`,
          year: currentYear,
          semesterIndex: semIdx,
          courses,
          electiveGroups,
          totalCredits,
        });
      }
    }

    return semesters;
  }

  /**
   * 解析标准纵向 2D 表格矩阵
   */
  private parseVerticalMatrix(matrix: string[][]): StudyPlanSemester[] {
    let colName = -1;
    let colCode = -1;
    let colClass = -1;
    let colCredits = -1;
    let colSemester = -1;
    let headerRowIdx = -1;

    // 探测表头行
    for (let r = 0; r < Math.min(matrix.length, 15); r++) {
      const row = matrix[r];
      let foundName = -1;
      let foundCode = -1;
      let foundClass = -1;
      let foundCredit = -1;
      let foundSem = -1;

      row.forEach((cell, idx) => {
        const t = cell.toLowerCase();
        if (foundName === -1 && /name\s+of\s+course|course\s*name|课程名|课程名称/.test(t)) {
          foundName = idx;
        } else if (foundCode === -1 && /code\s+of|course\s*code|课程代码|课号|代码/.test(t)) {
          foundCode = idx;
        } else if (foundClass === -1 && /classif|category|type|类别|性质/.test(t)) {
          foundClass = idx;
        } else if (foundCredit === -1 && /credit|学分/.test(t)) {
          foundCredit = idx;
        } else if (foundSem === -1 && /semester|term|学期/.test(t)) {
          foundSem = idx;
        }
      });

      if ((foundName !== -1 || foundCode !== -1) && foundCredit !== -1) {
        colName = foundName;
        colCode = foundCode;
        colClass = foundClass;
        colCredits = foundCredit;
        colSemester = foundSem;
        headerRowIdx = r;
        break;
      }
    }

    const semMap = new Map<string, StudyPlanSemester>();
    let currentSemKey = '未指定学期';
    let currentSemCode = '';
    let currentSemLabel = '未指定学期';
    let activeGroupBySem = new Map<string, string>();

    const getOrCreateSem = (key: string, semCode: string, label: string): StudyPlanSemester => {
      let sem = semMap.get(key);
      if (!sem) {
        sem = {
          id: randomId('sem'),
          semesterCode: semCode,
          label,
          courses: [],
          electiveGroups: [],
        };
        semMap.set(key, sem);
      }
      return sem;
    };

    // 表头上方也可能带有 SEMESTER 标题（如单学期导出）
    for (let r = 0; r < (headerRowIdx === -1 ? 0 : headerRowIdx); r++) {
      const joined = matrix[r].filter(Boolean).join(' ');
      const sh = parseSemesterHeader(joined);
      if (sh) {
        currentSemCode = sh.semesterCode;
        currentSemLabel = sh.label;
        currentSemKey = sh.semesterCode || sh.label;
      }
    }

    for (let r = headerRowIdx + 1; r < matrix.length; r++) {
      const row = matrix[r];
      const joined = row.filter(Boolean).join(' ');
      if (!joined) continue;

      if (/TOTAL\s+CREDIT/i.test(joined)) {
        const sem = semMap.get(currentSemKey);
        if (sem && colCredits !== -1) {
          const tc = parseFloat(row[colCredits] || '');
          if (!isNaN(tc)) sem.totalCredits = tc;
        }
        continue;
      }

      const sh = parseSemesterHeader(joined);
      if (sh && (colCredits === -1 || isNaN(parseFloat(row[colCredits] || '')))) {
        currentSemCode = sh.semesterCode;
        currentSemLabel = sh.label;
        currentSemKey = sh.semesterCode || sh.label;
        activeGroupBySem.delete(currentSemKey);
        getOrCreateSem(currentSemKey, currentSemCode, currentSemLabel);
        continue;
      }

      const banner = parseElectiveBanner(joined);
      if (banner) {
        const sem = getOrCreateSem(currentSemKey, currentSemCode, currentSemLabel);
        const eg: StudyPlanElectiveGroup = {
          id: randomId('eg'),
          ruleText: banner.ruleText,
          pickCount: banner.pickCount,
          targetCredits: banner.targetCredits,
        };
        sem.electiveGroups.push(eg);
        activeGroupBySem.set(currentSemKey, eg.id);
        continue;
      }

      // 若探测到明确表头，按列提取；否则按行尝试识别
      if (headerRowIdx !== -1) {
        const name = colName !== -1 ? row[colName] || '' : '';
        const code = colCode !== -1 ? row[colCode] || '' : '';
        const classification = colClass !== -1 ? row[colClass] || '' : '';
        const credits = parseFloat(row[colCredits] || '');
        if ((!name && !code) || isSummaryOrHeaderNoise(name) || isNaN(credits) || credits <= 0) {
          continue;
        }

        let targetKey = currentSemKey;
        let targetCode = currentSemCode;
        let targetLabel = currentSemLabel;
        if (colSemester !== -1 && row[colSemester]) {
          const cellSemCode = normalizeSemesterCode(row[colSemester]);
          targetCode = cellSemCode;
          targetLabel = cellSemCode ? formatSemesterLabel(cellSemCode) : row[colSemester];
          targetKey = cellSemCode || row[colSemester];
        }

        const sem = getOrCreateSem(targetKey, targetCode, targetLabel);
        sem.courses.push(
          buildCourse({
            courseName: name || code,
            courseCode: code,
            classification: classification || undefined,
            credits,
            electiveGroupId: activeGroupBySem.get(targetKey),
          })
        );
      } else {
        const parsedRow = this.parseSingleCourseLine(row.filter(Boolean).join(' | '));
        if (parsedRow) {
          const sem = getOrCreateSem(currentSemKey, currentSemCode, currentSemLabel);
          sem.courses.push(
            buildCourse({
              ...parsedRow,
              electiveGroupId: activeGroupBySem.get(currentSemKey),
            })
          );
        }
      }
    }

    return Array.from(semMap.values()).filter((s) => s.courses.length > 0);
  }

  /**
   * 行文本解析（供图片 OCR、自由粘贴文本、PDF 兜底使用）
   */
  private parseLineText(
    rawText: string,
    sourceFileName: string | undefined,
    parserUsed: string
  ): StudyPlanParseResult {
    const lines = rawText
      .split(/\r?\n/)
      .map((l) => cleanText(l))
      .filter(Boolean);

    const intake = detectIntake(rawText);
    const semesters: StudyPlanSemester[] = [];
    let currentSem: StudyPlanSemester | null = null;
    let activeElectiveGroupId: string | undefined;

    const ensureSemester = (): StudyPlanSemester => {
      if (!currentSem) {
        currentSem = {
          id: randomId('sem'),
          semesterCode: '',
          label: '未指定学期',
          courses: [],
          electiveGroups: [],
        };
        semesters.push(currentSem);
      }
      return currentSem;
    };

    for (const line of lines) {
      if (/TOTAL\s+CREDIT/i.test(line)) {
        const tc = line.match(/(\d+(?:\.\d+)?)\s*[|\]]*$/);
        if (tc && currentSem) {
          currentSem.totalCredits = parseFloat(tc[1]);
        }
        continue;
      }

      const semHeader = parseSemesterHeader(line);
      if (semHeader) {
        currentSem = {
          id: randomId('sem'),
          semesterCode: semHeader.semesterCode,
          label: semHeader.label,
          year: semHeader.year,
          semesterIndex: semHeader.semesterIndex,
          courses: [],
          electiveGroups: [],
        };
        semesters.push(currentSem);
        activeElectiveGroupId = undefined;
        continue;
      }

      const banner = parseElectiveBanner(line);
      if (banner) {
        const sem = ensureSemester();
        const eg: StudyPlanElectiveGroup = {
          id: randomId('eg'),
          ruleText: banner.ruleText,
          pickCount: banner.pickCount,
          targetCredits: banner.targetCredits,
        };
        sem.electiveGroups.push(eg);
        activeElectiveGroupId = eg.id;
        continue;
      }

      if (isSummaryOrHeaderNoise(line)) continue;

      const parsedCourse = this.parseSingleCourseLine(line);
      if (parsedCourse) {
        const sem = ensureSemester();
        sem.courses.push(
          buildCourse({
            ...parsedCourse,
            electiveGroupId: activeElectiveGroupId,
          })
        );
      }
    }

    const validSemesters = this.mergeAndSortSemesters(
      semesters.filter((s) => s.courses.length > 0)
    );

    if (validSemesters.length === 0) {
      throw new Error('未能从内容中识别出课程，请检查格式是否包含课程名和学分');
    }

    return {
      plan: {
        id: randomId('plan'),
        name: intake
          ? `Study Plan (Intake ${intake})`
          : sourceFileName?.replace(/\.[^.]+$/, '') || '导入的培养方案',
        intake,
        importedAt: Date.now(),
        sourceFileName,
        semesters: validSemesters,
      },
      warnings: [],
      parserUsed,
    };
  }

  /**
   * 尝试从单行文本解析一门课程（兼容竖线分列、XMUM 表行、代码前置、纯课程名+学分）
   */
  private parseSingleCourseLine(line: string): {
    courseName: string;
    courseCode?: string;
    classification?: string;
    credits: number;
  } | null {
    const cleaned = line
      .replace(/^[\[\]|]+/, '')
      .replace(/[\[\]|]+$/, '')
      .trim();

    if (!cleaned || cleaned.length < 3) return null;

    // 末尾必须能提取出一个合理学分（0.5 ~ 15，避免把年份/学期号当学分）
    const creditMatch = cleaned.match(/(?:^|[\s|,\t])(\d+(?:\.\d+)?)\s*$/);
    if (!creditMatch) return null;
    const credits = parseFloat(creditMatch[1]);
    if (isNaN(credits) || credits <= 0 || credits > 15) return null;

    let body = cleaned.slice(0, creditMatch.index).replace(/[|,\t]+$/, '').trim();
    if (!body) return null;

    // 提取 classification（若存在）
    let classification: string | undefined;
    const classMatch = body.match(CLASSIFICATION_REGEX);
    if (classMatch) {
      classification = classMatch[1];
      body = (
        body.slice(0, classMatch.index) +
        ' ' +
        body.slice((classMatch.index || 0) + classMatch[0].length)
      )
        .replace(/[|]+/g, ' ')
        .replace(/\s{2,}/g, ' ')
        .trim();
    }

    // 提取 courseCode（若存在）
    let courseCode: string | undefined;
    const codeMatch = body.match(COURSE_CODE_REGEX);
    if (codeMatch) {
      courseCode = codeMatch[1];
      body = (
        body.slice(0, codeMatch.index) +
        ' ' +
        body.slice((codeMatch.index || 0) + codeMatch[0].length)
      )
        .replace(/[|]+/g, ' ')
        .replace(/\s{2,}/g, ' ')
        .trim();
    }

    const courseName = cleanCourseName(body.replace(/[|]+/g, ' '));
    if (!courseName || courseName.length < 2 || isSummaryOrHeaderNoise(courseName)) {
      return null;
    }

    return {
      courseName,
      courseCode,
      classification,
      credits,
    };
  }

  private clusterByY(items: PdfTextItem[], tolerance = 4): PdfTextItem[][] {
    const sorted = [...items].sort((a, b) => a.y - b.y || a.x - b.x);
    const rows: PdfTextItem[][] = [];
    for (const item of sorted) {
      const lastRow = rows[rows.length - 1];
      if (lastRow && Math.abs(lastRow[0].y - item.y) <= tolerance) {
        lastRow.push(item);
      } else {
        rows.push([item]);
      }
    }
    for (const row of rows) {
      row.sort((a, b) => a.x - b.x);
    }
    return rows;
  }

  private groupItemsToLines(items: PdfTextItem[], yTolerance = 4): string[] {
    return this.clusterByY(items, yTolerance)
      .map((row) => row.map((r) => r.str).join(' ').trim())
      .filter(Boolean);
  }

  /**
   * 按学期代码去重合并并按时间正序排列（2309 → 2402 → ... → 2704）
   */
  private mergeAndSortSemesters(semesters: StudyPlanSemester[]): StudyPlanSemester[] {
    const byKey = new Map<string, StudyPlanSemester>();
    for (const sem of semesters) {
      const key = sem.semesterCode || sem.label;
      const existing = byKey.get(key);
      if (!existing) {
        byKey.set(key, {
          ...sem,
          courses: [...sem.courses],
          electiveGroups: [...sem.electiveGroups],
        });
      } else {
        const seenCodes = new Set(
          existing.courses.map(
            (c) => normalizeCourseCode(c.courseCode) || c.courseName.toLowerCase()
          )
        );
        for (const c of sem.courses) {
          const ck = normalizeCourseCode(c.courseCode) || c.courseName.toLowerCase();
          if (!seenCodes.has(ck) || c.kind === 'gen-elective') {
            seenCodes.add(ck);
            existing.courses.push(c);
          }
        }
        existing.electiveGroups.push(...sem.electiveGroups);
      }
    }

    return Array.from(byKey.values()).sort((a, b) => {
      if (a.semesterCode && b.semesterCode) {
        return a.semesterCode.localeCompare(b.semesterCode);
      }
      if (a.semesterCode) return -1;
      if (b.semesterCode) return 1;
      return 0;
    });
  }
}
