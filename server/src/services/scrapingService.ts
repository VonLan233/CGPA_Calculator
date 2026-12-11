import axios from 'axios';
import * as cheerio from 'cheerio';
import type { GradeStatus, LetterGrade } from '../shared/types/grade.js';
import {
  GRADE_POINT_MAP,
  ALL_GRADES,
  normalizeCourseCode,
  normalizeSemesterCode,
  formatSemesterLabel,
  isPassFailCourse,
} from '../shared/types/grade.js';

export class ScrapingError extends Error {
  code: 'AUTH_FAILED' | 'AUTH_EXPIRED' | 'NETWORK_ERROR' | 'TIMEOUT' | 'PARSE_ERROR' | 'NO_DATA';

  constructor(message: string, code: ScrapingError['code']) {
    super(message);
    this.name = 'ScrapingError';
    this.code = code;
  }
}

interface ScrapedCourse {
  courseCode: string;
  courseName: string;
  credits: number;
  letterGrade: LetterGrade;
  gradePoint: number;
  semester?: string;
  isRetake?: boolean;
  gradeStatus?: GradeStatus;
  rawGradeText?: string;
}

interface SemesterOption {
  value: string;
  label: string;
}

export interface ScrapeResult {
  courses: ScrapedCourse[];
  semester: string;
  semesters: SemesterOption[];
  warnings: string[];
}

/**
 * 当前学期已选课程（尚未有成绩）
 */
export interface CurrentSemesterCourse {
  courseCode: string;
  courseName: string;
  credits: number;
}

export interface CurrentSemesterResult {
  courses: CurrentSemesterCourse[];
  currentSemester?: string;
  currentSemesterLabel?: string;
  warnings: string[];
}

export interface AcSyncResult {
  grades: ScrapedCourse[];
  semesters: SemesterOption[];
  currentSemesterCourses: CurrentSemesterCourse[];
  currentSemester?: string;
  currentSemesterLabel?: string;
  warnings: string[];
}

function isLetterGrade(value: string): value is LetterGrade {
  return ALL_GRADES.includes(value as LetterGrade);
}

/**
 * 识别 XMUM 教务系统中不计入 CGPA 的特殊成绩（Pass/Fail、Exempt、Credit Transfer）
 */
function detectNonGpaStatus(
  normalizedGrade: string,
  regType = '',
  courseMeta?: { courseName?: string; courseCode?: string }
): { status: GradeStatus; label: string } | null {
  if (/^(CT|TR|T|TRANSFER|CREDITTRANSFER|转学分)$/i.test(normalizedGrade)) {
    return { status: 'credit_transfer', label: normalizedGrade || 'CT' };
  }
  if (/^(EX|EXEMPT|EXEMPTED|免修)$/i.test(normalizedGrade)) {
    return { status: 'exempt', label: normalizedGrade || 'EX' };
  }
  if (/^(P|PASS|S|SATISFACTORY|PASSED|通过)$/i.test(normalizedGrade)) {
    // 若注册类型为转学分，则归为 credit_transfer
    if (/transfer|转学分/i.test(regType)) {
      return { status: 'credit_transfer', label: 'CT' };
    }
    return { status: 'pass_fail', label: normalizedGrade || 'P' };
  }
  if (/^(NP|U|UNSATISFACTORY|NOPASS|FAIL|不通过)$/i.test(normalizedGrade)) {
    return { status: 'pass_fail', label: normalizedGrade || 'NP' };
  }
  // 已知通过制课程（如 Industrial Training and Practicum / MPU4.1）若返回 F，仍属于通过制不通过，不计入 CGPA
  if (normalizedGrade === 'F' && courseMeta && isPassFailCourse(courseMeta)) {
    return { status: 'pass_fail', label: 'F' };
  }
  return null;
}

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';

export class ScrapingService {
  private readonly baseUrl = 'https://ac.xmu.edu.my';
  private readonly timeout = 15000;

  /**
   * Login with username/password and return session cookie
   */
  async login(username: string, password: string): Promise<string> {
    try {
      const response = await axios.post(
        `${this.baseUrl}/index.php?c=Login&a=login`,
        new URLSearchParams({ username, password, user_lb: 'Student' }).toString(),
        {
          headers: {
            'Content-Type': 'application/x-www-form-urlencoded',
            'User-Agent': UA,
          },
          timeout: this.timeout,
          maxRedirects: 0,
          validateStatus: () => true,
        }
      );

      const html = typeof response.data === 'string' ? response.data : '';

      // Portal returns 200 with error-msg span on failed login
      if (html.includes('error-msg') || html.includes('password error') || html.includes('Access denied')) {
        throw new ScrapingError('学号或密码错误', 'AUTH_FAILED');
      }

      // Extract Set-Cookie headers
      const setCookieHeaders = response.headers['set-cookie'];
      if (!setCookieHeaders || setCookieHeaders.length === 0) {
        throw new ScrapingError('登录失败，无法获取会话', 'AUTH_FAILED');
      }

      const cookies = setCookieHeaders
        .map((c: string) => c.split(';')[0])
        .join('; ');

      return cookies;
    } catch (error) {
      if (error instanceof ScrapingError) throw error;
      if (axios.isAxiosError(error)) {
        if (error.code === 'ECONNABORTED') {
          throw new ScrapingError('请求超时，请检查网络连接', 'TIMEOUT');
        }
        throw new ScrapingError(`网络请求失败: ${error.message}`, 'NETWORK_ERROR');
      }
      throw new ScrapingError('登录失败', 'NETWORK_ERROR');
    }
  }

  /**
   * Scrape grades for a specific semester using session cookie
   */
  async scrapeGrades(params: {
    sessionCookie: string;
    semesterId: string;
  }): Promise<ScrapeResult> {
    const { sessionCookie, semesterId } = params;
    const warnings: string[] = [];

    const url = `${this.baseUrl}/student/index.php?c=Search&a=Cj&tm_id=${encodeURIComponent(semesterId)}`;

    let html: string;
    try {
      const response = await axios.get(url, {
        headers: {
          Cookie: sessionCookie,
          'User-Agent': UA,
        },
        timeout: this.timeout,
        maxRedirects: 5,
        validateStatus: () => true,
      });

      if (response.status === 403) {
        throw new ScrapingError('会话已过期，请重新登录', 'AUTH_EXPIRED');
      }

      html = response.data;
    } catch (error) {
      if (error instanceof ScrapingError) throw error;
      if (axios.isAxiosError(error)) {
        if (error.code === 'ECONNABORTED') {
          throw new ScrapingError('请求超时，请检查网络连接', 'TIMEOUT');
        }
        throw new ScrapingError(`网络请求失败: ${error.message}`, 'NETWORK_ERROR');
      }
      throw new ScrapingError('未知网络错误', 'NETWORK_ERROR');
    }

    if (html.includes('拒绝访问')) {
      throw new ScrapingError('会话已过期，请重新登录', 'AUTH_EXPIRED');
    }

    const $ = cheerio.load(html);

    // Extract available semesters from the <select> dropdown
    const semesters: SemesterOption[] = [];
    $('#tm_id option').each((_: number, el: unknown) => {
      const opt = $(el as cheerio.Element);
      const value = opt.attr('value');
      const label = opt.text().trim();
      if (value) {
        semesters.push({ value, label });
      }
    });

    // Parse grades from #data_table
    const courses = this.parseDataTable($, warnings);

    if (courses.length === 0) {
      throw new ScrapingError(
        '未找到成绩数据，请检查学期是否正确',
        'NO_DATA'
      );
    }

    return { courses, semester: semesterId, semesters, warnings };
  }

  /**
   * Scrape grades from ALL available semesters
   */
  async scrapeAllGrades(sessionCookie: string): Promise<ScrapeResult> {
    const warnings: string[] = [];

    // First fetch the page without tm_id to get the semester list
    const indexUrl = `${this.baseUrl}/student/index.php?c=Search&a=Cj`;
    const indexResponse = await axios.get(indexUrl, {
      headers: { Cookie: sessionCookie, 'User-Agent': UA },
      timeout: this.timeout,
      maxRedirects: 5,
      validateStatus: () => true,
    });

    if (indexResponse.status === 403 || (typeof indexResponse.data === 'string' && indexResponse.data.includes('拒绝访问'))) {
      throw new ScrapingError('会话已过期，请重新登录', 'AUTH_EXPIRED');
    }

    const $index = cheerio.load(indexResponse.data);
    const semesters: SemesterOption[] = [];
    $index('#tm_id option').each((_: number, el: unknown) => {
      const opt = $index(el as cheerio.Element);
      const value = opt.attr('value');
      const label = opt.text().trim();
      if (value) semesters.push({ value, label });
    });

    if (semesters.length === 0) {
      throw new ScrapingError('未找到可用学期', 'NO_DATA');
    }

    // Scrape each semester sequentially
    const allCourses: ScrapedCourse[] = [];
    for (const sem of semesters) {
      const url = `${this.baseUrl}/student/index.php?c=Search&a=Cj&tm_id=${encodeURIComponent(sem.value)}`;
      try {
        const response = await axios.get(url, {
          headers: { Cookie: sessionCookie, 'User-Agent': UA },
          timeout: this.timeout,
          maxRedirects: 5,
          validateStatus: () => true,
        });

        if (response.status === 403) continue;

        const $ = cheerio.load(response.data);
        const courses = this.parseDataTable($, warnings);
        // Tag each course with its semester label
        for (const c of courses) {
          c.semester = sem.label;
        }
        allCourses.push(...courses);
      } catch {
        warnings.push(`学期 ${sem.label} 抓取失败，已跳过`);
      }
    }

    if (allCourses.length === 0) {
      throw new ScrapingError('所有学期均未找到成绩数据', 'NO_DATA');
    }

    // Deduplicate: for the same course code, a retake replaces the original.
    // Semesters are in reverse-chronological order (newest first), so we
    // iterate in order and keep the first (newest) entry per course code.
    const seen = new Map<string, number>();
    const deduped: ScrapedCourse[] = [];
    for (const course of allCourses) {
      const key = normalizeCourseCode(course.courseCode);
      if (!key) {
        deduped.push(course);
        continue;
      }
      const existingIdx = seen.get(key);
      if (existingIdx === undefined) {
        seen.set(key, deduped.length);
        deduped.push(course);
      } else {
        // Newer entry (current) appeared first in the list, so the existing
        // one is already the newest. Mark the duplicate (older) as superseded.
        // But if the current one is explicitly a retake, it overrides.
        if (course.isRetake) {
          deduped[existingIdx] = course;
          warnings.push(`课程 "${course.courseName}" (${key}) 检测到重修，使用重修成绩`);
        } else {
          // The existing entry (appeared earlier = newer semester) already wins.
          // Mark it as having a retake history.
          warnings.push(`课程 "${course.courseName}" (${key}) 出现多次，使用最新学期成绩`);
        }
      }
    }

    return {
      courses: deduped,
      semester: 'all',
      semesters,
      warnings,
    };
  }

  /**
   * Scrape currently enrolled courses for the current semester.
   * URL: /student/index.php?c=Default&a=Wdkc (auto-selects current semester)
   *
   * Columns: No. | Course Code | Course Name | Credit | Lecturer | Time & Venue
   *          | Teaching Week | Registration Type | Student No.
   * Indices:  0  |     1       |      2      |   3    |    4     |       5
   *          |        6       |          7        |       8
   *
   * Same course code can appear multiple times (Lab + Lecture); they are
   * deduplicated by stripped course code.
   */
  async scrapeCurrentSemester(sessionCookie: string): Promise<CurrentSemesterResult> {
    const warnings: string[] = [];
    const url = `${this.baseUrl}/student/index.php?c=Default&a=Wdkc`;

    let html: string;
    try {
      const response = await axios.get(url, {
        headers: {
          Cookie: sessionCookie,
          'User-Agent': UA,
        },
        timeout: this.timeout,
        maxRedirects: 5,
        validateStatus: () => true,
      });

      if (response.status === 403) {
        throw new ScrapingError('会话已过期，请重新登录', 'AUTH_EXPIRED');
      }

      html = response.data;
    } catch (error) {
      if (error instanceof ScrapingError) throw error;
      if (axios.isAxiosError(error)) {
        if (error.code === 'ECONNABORTED') {
          throw new ScrapingError('请求超时，请检查网络连接', 'TIMEOUT');
        }
        throw new ScrapingError(`网络请求失败: ${error.message}`, 'NETWORK_ERROR');
      }
      throw new ScrapingError('未知网络错误', 'NETWORK_ERROR');
    }

    if (typeof html === 'string' && html.includes('拒绝访问')) {
      throw new ScrapingError('会话已过期，请重新登录', 'AUTH_EXPIRED');
    }

    const $ = cheerio.load(html);
    const { currentSemester, currentSemesterLabel } = this.extractCurrentSemesterMeta($);
    const courses = this.parseCurrentSemesterTable($, warnings);

    if (courses.length === 0) {
      throw new ScrapingError('未找到本学期课程数据', 'NO_DATA');
    }

    return { courses, currentSemester, currentSemesterLabel, warnings };
  }

  /**
   * 尝试从 Wdkc（我的课程）页面中提取当前活跃学期编号（标准化 YYYYMM）及展示文本
   */
  private extractCurrentSemesterMeta($: ReturnType<typeof cheerio.load>): {
    currentSemester?: string;
    currentSemesterLabel?: string;
  } {
    // 1) 检查页面内学期下拉框选中项
    const selectedOpt =
      $('#tm_id option:selected').first().length > 0
        ? $('#tm_id option:selected').first()
        : $('select[name="tm_id"] option:selected').first();

    if (selectedOpt.length > 0) {
      const rawVal = selectedOpt.attr('value') || '';
      const rawText = selectedOpt.text().trim();
      const norm = normalizeSemesterCode(rawVal) || normalizeSemesterCode(rawText);
      if (norm) {
        return {
          currentSemester: norm,
          currentSemesterLabel: rawText || formatSemesterLabel(norm),
        };
      }
    }

    // 2) 检查隐藏域
    const hiddenVal = $('input[name="tm_id"]').first().attr('value');
    if (hiddenVal) {
      const norm = normalizeSemesterCode(hiddenVal);
      if (norm) {
        return {
          currentSemester: norm,
          currentSemesterLabel: formatSemesterLabel(norm),
        };
      }
    }

    // 3) 检查页面标题 / 面包屑 / 提示文案里的学期（如 "2026/09"、"2026-09"、"202609"）
    const headerCandidates = [
      $('h1, h2, h3, h4, .page-header, .panel-title, .box-title, caption').text(),
      $('.breadcrumb, .alert, .search-bar, form').first().text(),
    ];
    for (const text of headerCandidates) {
      const match = text.match(/\b(20\d{2})[/\-]?(02|04|09|0[1-9]|1[0-2])\b/);
      if (match) {
        const norm = `${match[1]}${match[2]}`;
        return {
          currentSemester: norm,
          currentSemesterLabel: formatSemesterLabel(norm),
        };
      }
    }

    return {};
  }

  /**
   * Parse current-semester course list table from #data_table.
   * Lab + Lecture entries of the same courseCode are merged into one.
   */
  private parseCurrentSemesterTable(
    $: ReturnType<typeof cheerio.load>,
    warnings: string[]
  ): CurrentSemesterCourse[] {
    const dataTable = $('#data_table');
    if (dataTable.length === 0) {
      throw new ScrapingError('页面中未找到课程表格', 'PARSE_ERROR');
    }

    // courseCode (stripped of *) -> merged course
    const byKey = new Map<string, CurrentSemesterCourse>();

    const rows = dataTable.find('tbody tr');
    rows.each((_: number, el: unknown) => {
      const row = $(el as cheerio.Element);
      const cells = row.find('td');

      // Skip summary rows or malformed rows
      if (cells.length < 4) return;
      if (cells.first().attr('colspan')) return;

      const rawCode = cells.eq(1).text().trim();
      const rawName = cells.eq(2).text().trim();
      const creditsText = cells.eq(3).text().trim();

      if (!rawCode || !rawName) return;

      const credits = parseFloat(creditsText);
      if (isNaN(credits) || credits <= 0) {
        warnings.push(`跳过课程 "${rawName}": 学分无效 (${creditsText})`);
        return;
      }

      // Strip trailing * (means selective major course — informational only)
      const courseCode = rawCode.replace(/\*+$/, '').trim();
      const dedupKey = normalizeCourseCode(courseCode) || courseCode;

      // Clean course name: drop component markers like "(CST Lab)", "(CST Lecture)",
      // bare faculty tags like "(CST)", and group markers like "(Group 2)"
      const courseName = rawName
        .replace(/\s*\([A-Z]+\s+(Lab|Lecture)\)/gi, '')
        .replace(/\s*\([A-Z]{2,}\)/g, '')
        .replace(/\s*\(Group\s+\d+\)/gi, '')
        .replace(/\s{2,}/g, ' ')
        .trim();

      if (!courseName) return;

      // Dedup: same courseCode = same course (Lab + Lecture share credit count)
      const existing = byKey.get(dedupKey);
      if (existing) {
        // Sanity check: credits should match. If they don't, keep the larger one.
        if (existing.credits !== credits) {
          warnings.push(
            `课程 "${courseName}" (${courseCode}) 的多条记录学分不一致 (${existing.credits} vs ${credits})，取较大值`
          );
          existing.credits = Math.max(existing.credits, credits);
        }
        return;
      }

      byKey.set(dedupKey, { courseCode, courseName, credits });
    });

    return Array.from(byKey.values());
  }

  /**
   * 联合同步：单次登录，同时拉取历史成绩与本学期已选课程。
   * 某一项无数据时（如假期未选课，或新生尚无成绩）会优雅降级为警告而非整次失败。
   */
  async loginAndSyncAll(params: {
    username: string;
    password: string;
    semesterId?: string;
    includeGrades?: boolean;
    includeCurrentSemester?: boolean;
  }): Promise<AcSyncResult> {
    const includeGrades = params.includeGrades !== false;
    const includeCurrentSemester = params.includeCurrentSemester !== false;
    const semesterId = params.semesterId || 'all';

    const sessionCookie = await this.login(params.username, params.password);
    const warnings: string[] = [];

    let grades: ScrapedCourse[] = [];
    let semesters: SemesterOption[] = [];
    let currentSemesterCourses: CurrentSemesterCourse[] = [];
    let currentSemester: string | undefined;
    let currentSemesterLabel: string | undefined;

    let gradesError: ScrapingError | null = null;
    let currentError: ScrapingError | null = null;

    if (includeGrades) {
      try {
        const gradeRes =
          semesterId === 'all'
            ? await this.scrapeAllGrades(sessionCookie)
            : await this.scrapeGrades({ sessionCookie, semesterId });
        grades = gradeRes.courses;
        semesters = gradeRes.semesters;
        warnings.push(...gradeRes.warnings);
      } catch (err) {
        if (err instanceof ScrapingError) {
          if (err.code === 'AUTH_FAILED' || err.code === 'AUTH_EXPIRED') throw err;
          gradesError = err;
        } else {
          gradesError = new ScrapingError(
            err instanceof Error ? err.message : '成绩抓取失败',
            'NETWORK_ERROR'
          );
        }
      }
    }

    if (includeCurrentSemester) {
      try {
        const curRes = await this.scrapeCurrentSemester(sessionCookie);
        currentSemesterCourses = curRes.courses;
        currentSemester = curRes.currentSemester;
        currentSemesterLabel = curRes.currentSemesterLabel;
        warnings.push(...curRes.warnings);
      } catch (err) {
        if (err instanceof ScrapingError) {
          if (err.code === 'AUTH_FAILED' || err.code === 'AUTH_EXPIRED') throw err;
          currentError = err;
        } else {
          currentError = new ScrapingError(
            err instanceof Error ? err.message : '本学期课程抓取失败',
            'NETWORK_ERROR'
          );
        }
      }
    }

    // 两项全失败时抛出主错误
    if (
      (includeGrades && grades.length === 0 && gradesError) &&
      (!includeCurrentSemester || (currentSemesterCourses.length === 0 && currentError))
    ) {
      throw gradesError;
    }
    if (
      !includeGrades &&
      includeCurrentSemester &&
      currentSemesterCourses.length === 0 &&
      currentError
    ) {
      throw currentError;
    }

    if (gradesError) {
      warnings.push(`历史成绩未获取到（${gradesError.message}）`);
    }
    if (currentError) {
      warnings.push(`本学期课程未获取到（${currentError.message}），仅同步了历史成绩`);
    }

    // 若 Wdkc 页面未能直接提取当前学期，尝试从学期列表推算（通常是最新学期或下一学期）
    if (!currentSemester && semesters.length > 0) {
      const topSem = semesters[0];
      const norm = normalizeSemesterCode(topSem.value) || normalizeSemesterCode(topSem.label);
      if (norm) {
        // 如果本学期课程代码大多尚未出现在最新已出成绩的学期中，标记该最新下拉学期或保持空
        const gradedInTop = new Set(
          grades
            .filter((g) => normalizeSemesterCode(g.semester) === norm)
            .map((g) => normalizeCourseCode(g.courseCode))
        );
        const curCodes = currentSemesterCourses.map((c) => normalizeCourseCode(c.courseCode));
        const overlapCount = curCodes.filter((c) => gradedInTop.has(c)).length;
        if (curCodes.length > 0 && overlapCount === 0) {
          // 当前在修课还没出成绩，说明当前学期比成绩单最新学期更新（若下拉列表首项即为当前学期则直接用）
          const hasAnyGradeInTop = gradedInTop.size > 0;
          if (!hasAnyGradeInTop) {
            currentSemester = norm;
            currentSemesterLabel = topSem.label || formatSemesterLabel(norm);
          }
        }
      }
    }

    return {
      grades,
      semesters,
      currentSemesterCourses,
      currentSemester,
      currentSemesterLabel,
      warnings,
    };
  }

  /**
   * Full flow: login + scrape current semester courses
   */
  async loginAndScrapeCurrentSemester(params: {
    username: string;
    password: string;
  }): Promise<CurrentSemesterResult> {
    const sessionCookie = await this.login(params.username, params.password);
    return this.scrapeCurrentSemester(sessionCookie);
  }

  /**
   * Full flow: login + scrape grades (single semester or all)
   */
  async loginAndScrape(params: {
    username: string;
    password: string;
    semesterId: string;
  }): Promise<ScrapeResult> {
    const sessionCookie = await this.login(params.username, params.password);

    if (params.semesterId === 'all') {
      return this.scrapeAllGrades(sessionCookie);
    }

    return this.scrapeGrades({ sessionCookie, semesterId: params.semesterId });
  }

  /**
   * Parse the known #data_table structure from the portal.
   *
   * Headers: No. | Course Code | Course Name | Credit | Grade | Grade Point | Registration Type | Final Examination Status
   * Indices:  0  |     1       |      2      |   3    |   4   |      5      |        6          |          7
   *
   * The last 2 rows are GPA / CGPA summary rows (use colspan).
   */
  private parseDataTable(
    $: ReturnType<typeof cheerio.load>,
    warnings: string[]
  ): ScrapedCourse[] {
    const courses: ScrapedCourse[] = [];
    const dataTable = $('#data_table');

    if (dataTable.length === 0) {
      // Fallback: try any table with thead
      const tables = $('table');
      for (let t = 0; t < tables.length; t++) {
        const result = this.parseGenericTable($, tables.eq(t), warnings);
        if (result.length > 0) return result;
      }
      throw new ScrapingError('页面中未找到成绩表格', 'PARSE_ERROR');
    }

    const rows = dataTable.find('tbody tr');
    rows.each((_: number, el: unknown) => {
      const row = $(el as cheerio.Element);
      const cells = row.find('td');

      // Skip summary rows (GPA/CGPA) which use colspan
      if (cells.length < 5) return;
      const firstCellColspan = cells.first().attr('colspan');
      if (firstCellColspan) return;

      const courseCode = cells.eq(1).text().trim().replace(/\*+$/, '').trim();
      const courseName = cells.eq(2).text().trim();
      const creditsText = cells.eq(3).text().trim();
      const gradeText = cells.eq(4).text().trim();
      const regType = cells.length > 6 ? cells.eq(6).text().trim() : '';

      if (!courseName) return;

      const credits = parseFloat(creditsText);
      if (isNaN(credits) || credits <= 0) {
        warnings.push(`跳过课程 "${courseName}": 学分无效 (${creditsText})`);
        return;
      }

      let normalizedGrade = gradeText.replace(/\s+/g, '').toUpperCase()
        .replace('＋', '+').replace('－', '-');
      // 厦大马来西亚分校无 A+ 制，若门户返回 A+ 统一按 A 处理
      if (normalizedGrade === 'A+') normalizedGrade = 'A';

      const nonGpa = detectNonGpaStatus(normalizedGrade, regType, {
        courseName,
        courseCode,
      });
      if (nonGpa) {
        courses.push({
          courseCode,
          courseName,
          credits,
          letterGrade: 'A',
          gradePoint: 0,
          gradeStatus: nonGpa.status,
          rawGradeText: gradeText.trim() || nonGpa.label,
        });
        return;
      }

      if (!isLetterGrade(normalizedGrade)) {
        warnings.push(`跳过课程 "${courseName}": 无法识别成绩 "${gradeText}"`);
        return;
      }

      const isRetake = /retake|重修|re-take|re-sit/i.test(regType);

      courses.push({
        courseCode,
        courseName,
        credits,
        letterGrade: normalizedGrade,
        gradePoint: GRADE_POINT_MAP[normalizedGrade],
        isRetake,
        gradeStatus: 'graded',
      });
    });

    return courses;
  }

  /**
   * Fallback: parse a generic table by detecting columns from header keywords
   */
  private parseGenericTable(
    $: ReturnType<typeof cheerio.load>,
    table: ReturnType<ReturnType<typeof cheerio.load>>,
    warnings: string[]
  ): ScrapedCourse[] {
    const courses: ScrapedCourse[] = [];
    const headerRow = table.find('thead tr, tr').first();
    const headerCells = headerRow.find('th, td');
    if (headerCells.length < 4) return courses;

    const KEYWORDS: Record<string, string[]> = {
      courseCode: ['Course Code', '课程代码', '课程编号'],
      courseName: ['Course Name', '课程名', '课程名称'],
      credits: ['Credit', '学分'],
      grade: ['Grade', '成绩', '等级'],
    };

    const columnMap: Record<string, number> = {};
    headerCells.each((index: number, cell: unknown) => {
      const text = $(cell as cheerio.Element).text().trim();
      for (const [field, keywords] of Object.entries(KEYWORDS)) {
        if (columnMap[field] !== undefined) continue;
        // Use exact match first, then partial
        if (keywords.some((kw) => text === kw || text.startsWith(kw))) {
          columnMap[field] = index;
        }
      }
    });

    if (!columnMap.courseName || !columnMap.credits || !columnMap.grade) return courses;

    const dataRows = table.find('tbody tr').length > 0
      ? table.find('tbody tr')
      : table.find('tr').slice(1);

    dataRows.each((_: number, el: unknown) => {
      const cells = $(el as cheerio.Element).find('td');
      if (cells.length < 4) return;
      if (cells.first().attr('colspan')) return;

      const courseCode = columnMap.courseCode !== undefined ? cells.eq(columnMap.courseCode).text().trim() : '';
      const courseName = cells.eq(columnMap.courseName).text().trim();
      const creditsText = cells.eq(columnMap.credits).text().trim();
      const gradeText = cells.eq(columnMap.grade).text().trim();

      if (!courseName) return;

      const credits = parseFloat(creditsText);
      if (isNaN(credits) || credits <= 0) {
        warnings.push(`跳过课程 "${courseName}": 学分无效 (${creditsText})`);
        return;
      }

      let normalizedGrade = gradeText.replace(/\s+/g, '').toUpperCase()
        .replace('＋', '+').replace('－', '-');
      // 厦大马来西亚分校无 A+ 制，若门户返回 A+ 统一按 A 处理
      if (normalizedGrade === 'A+') normalizedGrade = 'A';

      const cleanCode = courseCode.replace(/\*+$/, '').trim();
      const nonGpa = detectNonGpaStatus(normalizedGrade, '', {
        courseName,
        courseCode: cleanCode,
      });
      if (nonGpa) {
        courses.push({
          courseCode: cleanCode,
          courseName,
          credits,
          letterGrade: 'A',
          gradePoint: 0,
          gradeStatus: nonGpa.status,
          rawGradeText: gradeText.trim() || nonGpa.label,
        });
        return;
      }

      if (!isLetterGrade(normalizedGrade)) {
        warnings.push(`跳过课程 "${courseName}": 无法识别成绩 "${gradeText}"`);
        return;
      }

      courses.push({
        courseCode: courseCode.replace(/\*+$/, '').trim(),
        courseName,
        credits,
        letterGrade: normalizedGrade,
        gradePoint: GRADE_POINT_MAP[normalizedGrade],
        gradeStatus: 'graded',
      });
    });

    return courses;
  }
}
