/**
 * 成绩等级类型（厦大马来西亚分校无 A+）
 */
export type LetterGrade =
  | 'A' | 'A-'
  | 'B+' | 'B' | 'B-'
  | 'C+' | 'C' | 'C-'
  | 'D+' | 'D' | 'D-'
  | 'F';

/**
 * 绩点映射表 - 厦门大学马来西亚分校 4.0 制
 */
export const GRADE_POINT_MAP: Record<LetterGrade, number> = {
  'A':  4.0,
  'A-': 3.7,
  'B+': 3.3,
  'B':  3.0,
  'B-': 2.7,
  'C+': 2.3,
  'C':  2.0,
  'C-': 1.7,
  'D+': 1.3,
  'D':  1.0,
  'D-': 0.7,
  'F':  0,
};

/**
 * 所有等级（按绩点降序排列）
 */
export const ALL_GRADES: LetterGrade[] = [
  'A', 'A-', 'B+', 'B', 'B-', 'C+', 'C', 'C-', 'D+', 'D', 'D-', 'F'
];

/**
 * 所有有效绩点（按降序排列）— 用于绩点下拉选择器
 */
export const ALL_GRADE_POINTS: number[] = ALL_GRADES.map(g => GRADE_POINT_MAP[g]);

/**
 * 从绩点反查等级。容差 0.01，找不到时返回 'F'。
 */
export function gradePointToLetterGrade(gp: number): LetterGrade {
  for (const letter of ALL_GRADES) {
    if (Math.abs(GRADE_POINT_MAP[letter] - gp) < 0.01) return letter;
  }
  return 'F';
}

/**
 * 防御性归一化：处理历史数据（例如已被持久化的 'A+'）或外部输入里的非法值。
 * - 'A+' 历史值 → 'A'
 * - 其他合法 letter 原样返回
 * - 完全识别不出的值返回 'F'
 */
export function normalizeLetterGrade(input: string | null | undefined): LetterGrade {
  if (!input) return 'F';
  const v = String(input).trim().toUpperCase();
  if (v === 'A+') return 'A';
  if ((ALL_GRADES as readonly string[]).includes(v)) return v as LetterGrade;
  return 'F';
}

/**
 * 规范化单个课程代码：去空白、转大写、剥离尾部星号及常见 OCR 杂符。
 * 例: "CST 401*" → "CST401", "BSC 106" → "BSC106"
 */
export function normalizeCourseCode(code?: string | null): string {
  if (!code) return '';
  return String(code)
    .trim()
    .toUpperCase()
    .replace(/[*°"'%#]+$/g, '')
    .replace(/\s+/g, '');
}

/**
 * 展开斜杠/逗号分隔的复合课程代码，返回去重后的规范代码数组。
 * 例: "MPU1.1-I / MPU3182" → ["MPU1.1-I", "MPU3182"]
 */
export function expandCourseCodes(raw?: string | null): string[] {
  if (!raw) return [];
  const parts = String(raw)
    .split(/[/,、|]/)
    .map((part) => normalizeCourseCode(part))
    .filter(Boolean);
  return Array.from(new Set(parts));
}

/**
 * 判断课程代码是否为通识选修占位符（如 Gxxxx / Table 1b）
 */
export function isPlaceholderCourseCode(code?: string | null): boolean {
  const norm = normalizeCourseCode(code);
  if (!norm) return false;
  return /^G[X*]+$/i.test(norm) || /^X{3,}$/i.test(norm) || norm === 'ELECTIVE';
}

/**
 * 规范化 XMUM 学期代码为 6 位 YYYYMM 字符串（便于排序和比较）。
 * 支持:
 *  - "202704" / "2027/04" / "2027-04" → "202704"
 *  - "2704" / "SEMESTER 3 (18 WEEKS) - 2704" / "-2502" → "202704" / "202502"
 * 无法识别时返回 ""。
 */
export function normalizeSemesterCode(input?: string | null): string {
  if (!input) return '';
  const text = String(input).trim();
  if (!text) return '';

  // 1) 显式 4 位年 + 2 位月（2023/09, 2023-09, 202309）
  const fullMatch = text.match(/\b(20\d{2})[/\-.]?(0[1-9]|1[0-2])\b/);
  if (fullMatch) {
    return `${fullMatch[1]}${fullMatch[2]}`;
  }

  // 2) XMUM 4 位简写学期码（如 - 2309, -2502, 2704）
  // 常见月份为 02 / 04 / 09，也兼容 01-12（限定年份 15-49 避免误匹配课程号如 104 / 401）
  const shortMatch = text.match(/(?:^|[\s\-–—(])([1-4]\d)(0[1-9]|1[0-2])(?=$|[\s)\].,:;])/);
  if (shortMatch) {
    return `20${shortMatch[1]}${shortMatch[2]}`;
  }

  return '';
}

/**
 * 将规范学期码格式化为展示文本："202704" → "2027/04"
 */
export function formatSemesterLabel(input?: string | null): string {
  const norm = normalizeSemesterCode(input);
  if (norm.length === 6) {
    return `${norm.slice(0, 4)}/${norm.slice(4, 6)}`;
  }
  return input ? String(input).trim() : '';
}

/**
 * 比较两个学期先后：< 0 表示 a 早于 b，> 0 表示 a 晚于 b，0 表示相等或均为空。
 */
export function compareSemesters(a?: string | null, b?: string | null): number {
  const na = normalizeSemesterCode(a);
  const nb = normalizeSemesterCode(b);
  if (!na && !nb) return 0;
  if (!na) return -1;
  if (!nb) return 1;
  return parseInt(na, 10) - parseInt(nb, 10);
}

/**
 * 成绩计入状态（支持 XMUM Pass/Fail、免修、转专业转学分与未转入课程）
 * - graded: 正常计入 CGPA 与学分（默认）
 * - pass_fail: 通过制（如 P/S，MPU4.1 等），计入毕业/培养方案学分，不计入 CGPA
 * - credit_transfer: 转专业/转校转学分（如 CT/TR），计入培养方案学分，不计入 CGPA
 * - exempt: 免修（EX），计入培养方案学分，不计入 CGPA
 * - excluded_transfer: 转专业原专业未转入课程，保留记录但既不计入新专业 CGPA，也不计入通识选修池
 */
export type GradeStatus =
  | 'graded'
  | 'pass_fail'
  | 'credit_transfer'
  | 'exempt'
  | 'excluded_transfer';

/**
 * 判断一条成绩是否计入 CGPA 分子/分母
 */
export function isGradeCountedInCGPA(grade: { gradeStatus?: GradeStatus }): boolean {
  return !grade.gradeStatus || grade.gradeStatus === 'graded';
}

/**
 * 判断通过制成绩的原始文本是否代表「不通过」（NP / U / F / FAIL / 不通过）
 */
export function isPassFailGradeFailed(rawGradeText?: string | null): boolean {
  if (!rawGradeText) return false;
  return /^(NP|U|UNSATISFACTORY|NO\s*PASS|FAIL|F|不通过)$/i.test(rawGradeText.trim());
}

/**
 * 判断一条成绩是否计入培养方案已完成学分（graded 及格，或通过制的 Pass / 转学分 / 免修）
 */
export function isGradeCompletedForPlan(grade: {
  gradeStatus?: GradeStatus;
  gradePoint: number;
  rawGradeText?: string;
}): boolean {
  if (grade.gradeStatus === 'excluded_transfer') return false;
  if (grade.gradeStatus === 'pass_fail') {
    return !isPassFailGradeFailed(grade.rawGradeText);
  }
  if (
    grade.gradeStatus === 'credit_transfer' ||
    grade.gradeStatus === 'exempt'
  ) {
    return true;
  }
  return grade.gradePoint > 0;
}

/**
 * 判断一门课程是否为 XMUM 常见的「仅通过制 Pass/Fail（不算绩点，只有过和不过）」课程。
 * - 若显式设置了 isPassFail，直接以用户/数据设置为准；
 * - 否则自动识别 Industrial Training / Practicum / Internship / Community Service (MPU4.1) 等课程。
 */
export function isPassFailCourse(course: {
  courseName?: string;
  courseCode?: string;
  classification?: string;
  isPassFail?: boolean;
}): boolean {
  if (typeof course.isPassFail === 'boolean') return course.isPassFail;

  const name = (course.courseName || '').trim();
  const code = normalizeCourseCode(course.courseCode);
  const cls = (course.classification || '').trim();

  if (
    /\b(industrial\s+training|practicum|internship|co-?curricular|community\s+service)\b/i.test(
      name
    ) ||
    /实习|实训|工业训练|社区服务|社会服务/.test(name)
  ) {
    return true;
  }

  if (/^MPU4(?:\.\d+)?$/i.test(code)) {
    return true;
  }

  // 仅当 classification 严格为 Ind. Training / Industrial Training / Internship / Practicum 时匹配
  // （避免 PDF 跨行粘连导致普通专业课被误判）
  if (/^(?:ind\.?\s*training|industrial\s+training|internship|practicum)$/i.test(cls)) {
    return true;
  }

  return false;
}

/**
 * 课程成绩记录
 */
export interface Grade {
  id: string;
  courseName: string;
  courseCode?: string;
  credits: number;
  letterGrade: LetterGrade;
  gradePoint: number;
  semester?: string;
  isRetake?: boolean;
  /** 成绩计入类型（默认 'graded'） */
  gradeStatus?: GradeStatus;
  /** 原始等级文本（如 'P' / 'EX' / 'CT'），用于非绩点课程展示 */
  rawGradeText?: string;
  originalGradeId?: string;
  createdAt?: Date;
  updatedAt?: Date;
}

/**
 * CGPA计算结果
 */
export interface CGPAResult {
  cgpa: number;
  totalCredits: number;
  totalGradePoints: number;
  courseCount: number;
  gradeDistribution: Record<LetterGrade, number>;
}

/**
 * 重修建议
 */
export interface RetakeRecommendation {
  courseId: string;
  courseCode?: string;
  courseName: string;
  credits: number;
  currentGrade: LetterGrade;
  currentGradePoint: number;
  requiredGrade: LetterGrade;
  cgpaImpact: number;
  resultingCGPA?: number;
  priorityScore: number;
  difficultyScore: number;
  reasoning: string;
}

/**
 * 未来课程来源
 */
export type FutureCourseSource = 'ac-current' | 'study-plan' | 'manual';

/**
 * 重修课程记录添加时的原成绩快照（用于判断重修是否已出新成绩）
 */
export interface OriginalGradeSnapshot {
  gradePoint: number;
  letterGrade: LetterGrade;
  semester?: string;
}

/**
 * 未来课程
 */
export interface FutureCourse {
  id: string;
  courseName: string;
  credits: number;
  estimatedDifficulty?: 'easy' | 'medium' | 'hard';
  /** 课程代码，用于和已有成绩匹配（识别重修 / 自动核销已完成） */
  courseCode?: string;
  /** 是否为重修课程（已经修过的课重新选修） */
  isRetake?: boolean;
  /** 原成绩在 grades 列表中的 id（重修时用于覆盖计算） */
  originalGradeId?: string;
  /** 目标学期（标准化 YYYYMM，如 "202704"） */
  semester?: string;
  /** 课程来源 */
  source?: FutureCourseSource;
  /** 添加该未来课程时，成绩库里最新已出成绩的学期（YYYYMM） */
  baselineSemester?: string;
  /** 重修添加时的原成绩快照 */
  originalGradeSnapshot?: OriginalGradeSnapshot;
  /** 原记录是否为转学分/Pass/免修（不计绩点）：若选择重修拿绩点，重修后会新增计入 CGPA 分母 */
  isTransferRetake?: boolean;
  /** 培养方案原定学期（用于标记延修/提前修） */
  plannedSemester?: string;
  /** 是否为通识选修占位课（二月小学期 Table 1b 等，真实选课/出成绩后自动核销） */
  isGenElective?: boolean;
  /** 是否为通过制课程（如 Industrial Training and Practicum / MPU4.1，只区分过/不过，不计入 CGPA） */
  isPassFail?: boolean;
  /** 是否暂时取消选中（取消选中后保留在列表中便于随时重新勾选，不参与 CGPA 模拟与目标反算） */
  excluded?: boolean;
  /** 添加时间戳 */
  addedAt?: number;
}

/**
 * 培养方案（Study Plan）相关类型
 */
export type StudyPlanCourseKind = 'required' | 'elective' | 'gen-elective';

export interface StudyPlanCourse {
  id: string;
  courseName: string;
  courseCode: string;
  /** 规范化后的代码列表（支持 MPU1.1-I / MPU3182 这类多选一编码） */
  normalizedCodes: string[];
  classification?: string;
  credits: number;
  kind: StudyPlanCourseKind;
  electiveGroupId?: string;
  /** 是否为通过制课程（只区分过/不过，不计入 CGPA，计入毕业总学分） */
  isPassFail?: boolean;
}

export interface StudyPlanElectiveGroup {
  id: string;
  ruleText: string;
  pickCount: number;
  targetCredits?: number;
}

export interface StudyPlanSemester {
  id: string;
  /** 标准化 YYYYMM，如 "202704"（未识别到时可为空字符串） */
  semesterCode: string;
  label: string;
  year?: number;
  semesterIndex?: number;
  courses: StudyPlanCourse[];
  electiveGroups: StudyPlanElectiveGroup[];
  totalCredits?: number;
}

export interface StudyPlan {
  id: string;
  name: string;
  intake?: string;
  program?: string;
  importedAt: number;
  sourceFileName?: string;
  semesters: StudyPlanSemester[];
  /** 转专业等效学分映射：StudyPlanCourse.id → 成绩记录 Grade.id（异代码抵扣） */
  equivalencies?: Record<string, string>;
}

export interface StudyPlanParseResult {
  plan: StudyPlan;
  warnings: string[];
  parserUsed: string;
}

/**
 * 教务系统同步状态元数据
 */
export interface AcSyncState {
  gradesSynced: boolean;
  currentSemesterSynced: boolean;
  currentSemester?: string;
  currentSemesterLabel?: string;
  availableSemesters?: { value: string; label: string }[];
  lastSyncedAt?: number;
  lastSyncedFrom?: 'grade-entry' | 'future-planning';
}

/**
 * 课程规划建议
 */
export interface CoursePlanSuggestion {
  courseName: string;
  credits: number;
  suggestedGrade: LetterGrade;
  suggestedGradePoint: number;
  flexibility: 'strict' | 'moderate' | 'flexible';
  minAcceptableGrade: LetterGrade;
}

/**
 * 规划场景
 */
export interface PlanningScenario {
  name: string;
  description: string;
  /** key 为 FutureCourse.id（不是 courseName，避免同名课覆盖） */
  gradeDistribution: Record<string, LetterGrade>;
  resultingCGPA: number;
  feasibility: 'easy' | 'moderate' | 'challenging' | 'very_hard';
  /** 场景类型，前端用于决定是否显示"查看分配"按钮 */
  kind?: 'sprint' | 'balanced' | 'maintain' | 'target';
  /** 该场景下未来课程需要的平均绩点（仅 maintain/target 类型有意义） */
  requiredAvgGPA?: number;
  /** 该场景是否可达成（maintain/target 类型） */
  isAchievable?: boolean;
}
