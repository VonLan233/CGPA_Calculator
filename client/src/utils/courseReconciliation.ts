import type {
  AcSyncState,
  FutureCourse,
  Grade,
  StudyPlan,
  StudyPlanCourse,
  StudyPlanElectiveGroup,
  StudyPlanSemester,
} from '../types/grade';
import {
  compareSemesters,
  expandCourseCodes,
  formatSemesterLabel,
  isGradeCompletedForPlan,
  isGradeCountedInCGPA,
  isPassFailCourse,
  normalizeCourseCode,
  normalizeSemesterCode,
} from '../types/grade';

export type ReconciliationKind =
  | 'exact_completed'
  | 'semester_passed'
  | 'fuzzy_completed'
  | 'stale_manual';

export interface ReconciliationItem {
  futureCourse: FutureCourse;
  kind: ReconciliationKind;
  confidence: 'high' | 'medium' | 'low';
  defaultSelected: boolean;
  matchedGrade?: Grade;
  reason: string;
}

export type StudyPlanCourseStatus =
  | 'completed'
  | 'in_progress'
  | 'elective_satisfied'
  | 'remaining';

export type ScheduleVariance = 'early' | 'deferred' | 'on_track';

export interface EvaluatedStudyPlanCourse {
  course: StudyPlanCourse;
  status: StudyPlanCourseStatus;
  matchedGrade?: Grade;
  matchedFutureCourse?: FutureCourse;
  /** 是否通过异代码转学分等效映射匹配 */
  isEquivalencyMatch?: boolean;
  /** 排课进度偏差：early（提前修/提前规划）、deferred（延修/待补修）、on_track（按原计划） */
  scheduleVariance?: ScheduleVariance;
  /** 实际修读或规划的学期（与培养方案原定学期不同时展示） */
  actualSemester?: string;
  /** 仅对 gen-elective 占位课有意义：本学期实际修读的真实通识成绩列表 */
  matchedGenGrades?: Grade[];
  /** 仅对 gen-elective 占位课有意义：本学期在修/已规划的真实或占位通识课程 */
  matchedGenFutureCourses?: FutureCourse[];
  /** 仅对 gen-elective 占位课有意义：通识池分配到本槽位的已修学分 */
  genCompletedCredits?: number;
  /** 仅对 gen-elective 占位课有意义：通识池分配到本槽位的在修/已规划学分 */
  genInProgressCredits?: number;
  /** 仅对 gen-elective 占位课有意义：剩余未抵扣通识学分 */
  remainingGenCredits?: number;
}

export interface CategoryCreditSummary {
  category: string;
  totalCredits: number;
  completedCredits: number;
  inProgressCredits: number;
  remainingCredits: number;
}

export interface GenElectivePoolSummary {
  totalRequiredCredits: number;
  completedCredits: number;
  inProgressCredits: number;
  remainingCredits: number;
  completedCourses: Grade[];
  inProgressCourses: FutureCourse[];
}

export interface EvaluatedElectiveGroup {
  group: StudyPlanElectiveGroup;
  courses: EvaluatedStudyPlanCourse[];
  completedCount: number;
  inProgressCount: number;
  satisfied: boolean;
  effectiveRemainingCredits: number;
}

export interface EvaluatedStudyPlanSemester {
  semester: StudyPlanSemester;
  courses: EvaluatedStudyPlanCourse[];
  electiveGroups: EvaluatedElectiveGroup[];
  completedCredits: number;
  inProgressCredits: number;
  remainingCredits: number;
  isPastSemester: boolean;
  isCurrentSemester: boolean;
}

export interface EvaluatedStudyPlan {
  plan: StudyPlan;
  semesters: EvaluatedStudyPlanSemester[];
  totalPlanCredits: number;
  completedCredits: number;
  inProgressCredits: number;
  remainingCredits: number;
  /** 在修/已选中课程中计入 CGPA 的学分（排除 Industrial Training / MPU4.1 等通过制课程） */
  inProgressGpaCredits: number;
  /** 待修课程中计入 CGPA 的学分（排除通过制课程，用于精确计算毕业 CGPA 上限） */
  remainingGpaCredits: number;
  /** 尚未完成的通过制课程总学分（计入毕业学分但不计入 CGPA） */
  remainingPassFailCredits: number;
  unmatchedGenElectiveCreditsUsed: number;
  totalGenElectivePlanCredits: number;
  genElectiveSummary: GenElectivePoolSummary;
  /** 按课程分类（Common Core / Major Core / Major Elective / Compulsory / Gen. Elective 等）汇总 */
  categorySummary: CategoryCreditSummary[];
  /** 尚未被方案命名课程认领的成绩记录（供转专业同学手动绑定等效转学分） */
  unclaimedGrades: Grade[];
}

const STOPWORDS = new Set([
  'of',
  'and',
  'the',
  'in',
  'for',
  'to',
  'a',
  'an',
  'on',
  'with',
  'principles',
  'introduction',
  'fundamental',
  'fundamentals',
  'basic',
  'general',
  'course',
]);

/**
 * 获取成绩列表中最新的标准化已出成绩学期（YYYYMM），若无则返回 ""
 */
export function getLatestGradedSemester(grades: Grade[]): string {
  let latest = '';
  for (const g of grades) {
    const sem = normalizeSemesterCode(g.semester);
    if (sem && (!latest || compareSemesters(sem, latest) > 0)) {
      latest = sem;
    }
  }
  return latest;
}

/**
 * 获取所有已有成绩的标准化学期集合
 */
export function getGradedSemesterSet(grades: Grade[]): Set<string> {
  const set = new Set<string>();
  for (const g of grades) {
    const sem = normalizeSemesterCode(g.semester);
    if (sem) set.add(sem);
  }
  return set;
}

/**
 * 建立 规范化课程代码 → 最佳成绩记录 的映射（优先有效计绩点高分，其次 Pass/转学分/免修；跳过原专业未转入课）
 */
export function buildBestGradeByCode(grades: Grade[]): Map<string, Grade> {
  const map = new Map<string, Grade>();
  for (const g of grades) {
    if (g.gradeStatus === 'excluded_transfer') continue;
    const codes = expandCourseCodes(g.courseCode);
    for (const code of codes) {
      const existing = map.get(code);
      if (!existing) {
        map.set(code, g);
        continue;
      }
      const curGraded = isGradeCountedInCGPA(g);
      const exGraded = isGradeCountedInCGPA(existing);
      // 计绩点记录（如转学分重修后拿到的实际成绩）优先于纯转学分/Pass 记录
      if (curGraded && !exGraded) {
        map.set(code, g);
      } else if (curGraded === exGraded) {
        if (
          g.gradePoint > existing.gradePoint ||
          (g.gradePoint === existing.gradePoint &&
            compareSemesters(g.semester, existing.semester) > 0)
        ) {
          map.set(code, g);
        }
      }
    }
  }
  return map;
}

/**
 * 为「延修的过去学期课程」推荐一个合理的未来目标学期（优先当前教务学期，其次培养方案中下一个未出成绩的学期）
 */
export function suggestTargetSemesterForDeferred(params: {
  planSemesterCode?: string;
  studyPlan?: StudyPlan | null;
  grades: Grade[];
  acSync?: AcSyncState;
}): { targetSemester: string; isDeferred: boolean } {
  const { planSemesterCode, studyPlan, grades, acSync } = params;
  const normPlan = normalizeSemesterCode(planSemesterCode);
  const latestGraded = getLatestGradedSemester(grades);
  const currentAc = normalizeSemesterCode(acSync?.currentSemester);

  const isPast = Boolean(
    normPlan &&
      ((currentAc && compareSemesters(normPlan, currentAc) < 0) ||
        (!currentAc && latestGraded && compareSemesters(normPlan, latestGraded) <= 0))
  );

  if (!isPast) {
    return { targetSemester: normPlan, isDeferred: false };
  }

  // 延修课程：优先放到当前教务学期，或培养方案里紧邻的下一个未来学期
  if (currentAc && (!latestGraded || compareSemesters(currentAc, latestGraded) > 0)) {
    return { targetSemester: currentAc, isDeferred: true };
  }
  if (studyPlan) {
    const futureSem = studyPlan.semesters.find((s) => {
      const sc = normalizeSemesterCode(s.semesterCode);
      return sc && (!latestGraded || compareSemesters(sc, latestGraded) > 0);
    });
    if (futureSem) {
      return {
        targetSemester: normalizeSemesterCode(futureSem.semesterCode),
        isDeferred: true,
      };
    }
  }
  return { targetSemester: '', isDeferred: true };
}

function tokenizeName(name: string): string[] {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fa5]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
}

/**
 * 计算手动输入的未来课程名（常见简称/缩写如 "SE", "ARM", "Thesis"）与真实成绩课程名的相似度
 */
export function matchCourseNameSimilarity(
  futureName: string,
  gradeName: string,
  creditsEqual: boolean
): { score: number; reason: string } | null {
  const fRaw = futureName.trim().toLowerCase();
  const gRaw = gradeName.trim().toLowerCase();
  if (!fRaw || !gRaw) return null;

  // 1) 完全同名（忽略大小写和多余空格）
  const fNorm = fRaw.replace(/\s+/g, ' ');
  const gNorm = gRaw.replace(/\s+/g, ' ');
  if (fNorm === gNorm) {
    return {
      score: creditsEqual ? 0.99 : 0.9,
      reason: '课程名称完全一致',
    };
  }

  const fTokens = tokenizeName(futureName);
  const gTokens = tokenizeName(gradeName);
  if (fTokens.length === 0 || gTokens.length === 0) return null;

  // 2) 首字母缩写匹配（例如 SE ↔ Software Engineering, OS ↔ Principles of Operating Systems）
  const fCompact = fTokens.join('');
  if (fCompact.length >= 2 && fCompact.length <= 6 && /^[a-z0-9]+$/.test(fCompact)) {
    const allInitials = gTokens.map((t) => t[0]).join('');
    const sigTokens = gTokens.filter((t) => !STOPWORDS.has(t));
    const sigInitials = sigTokens.map((t) => t[0]).join('');

    if (
      (fCompact === allInitials || fCompact === sigInitials) &&
      creditsEqual
    ) {
      return {
        score: 0.86,
        reason: `缩写「${futureName.trim()}」与课程名首字母及学分一致`,
      };
    }

    // 也匹配前 N 个实词首字母（如 OOP ↔ Object-Oriented Programming - C++）
    if (
      fCompact.length >= 2 &&
      creditsEqual &&
      (allInitials.startsWith(fCompact) || sigInitials.startsWith(fCompact))
    ) {
      return {
        score: 0.82,
        reason: `缩写「${futureName.trim()}」与课程名前缀及学分一致`,
      };
    }
  }

  // 3) 关键整词命中（例如 "ARM" ↔ "ARM Assembly Language", "Compiler" ↔ "Compiler Principles"）
  if (fTokens.length === 1 && fTokens[0].length >= 3 && creditsEqual) {
    if (gTokens.includes(fTokens[0])) {
      return {
        score: 0.84,
        reason: `关键词「${futureName.trim()}」与课程名及学分一致`,
      };
    }
  }

  // 4) 子串包含（中文课程或较长英文简称）
  if (creditsEqual && fNorm.length >= 4 && (gNorm.includes(fNorm) || fNorm.includes(gNorm))) {
    return {
      score: 0.85,
      reason: '课程名称高度相似且学分一致',
    };
  }

  // 5) 词集合重叠度（Jaccard）
  const fSig = new Set(fTokens.filter((t) => !STOPWORDS.has(t)));
  const gSig = new Set(gTokens.filter((t) => !STOPWORDS.has(t)));
  if (fSig.size > 0 && gSig.size > 0) {
    let inter = 0;
    for (const t of fSig) {
      if (gSig.has(t)) inter++;
    }
    const union = fSig.size + gSig.size - inter;
    const jaccard = union > 0 ? inter / union : 0;
    if (jaccard >= 0.6 && creditsEqual) {
      return {
        score: Math.min(0.92, 0.75 + jaccard * 0.2),
        reason: '课程名称词汇高度重合且学分一致',
      };
    }
  }

  return null;
}

/**
 * 对账引擎：扫描 futureCourses 与 grades / acSync / studyPlan 的冲突与过期课程。
 * 绝不静默删数据，而是输出结构化待确认清单。
 */
export function reconcileFutureCourses(params: {
  futureCourses: FutureCourse[];
  grades: Grade[];
  acSync?: AcSyncState;
  studyPlan?: StudyPlan | null;
  dismissedIds?: string[];
}): ReconciliationItem[] {
  const { futureCourses, grades, acSync, studyPlan, dismissedIds = [] } = params;
  if (futureCourses.length === 0) return [];

  const dismissedSet = new Set(dismissedIds);
  const latestGradedSem = getLatestGradedSemester(grades);
  const gradedSemesters = getGradedSemesterSet(grades);
  const bestGradeByCode = buildBestGradeByCode(grades);
  const currentAcSem = normalizeSemesterCode(acSync?.currentSemester);

  // 若已导入 Study Plan，先算一次通识学分池，用于核销已修满或已被真实二月课替换的通识占位课
  const evalPlan = studyPlan
    ? evaluateStudyPlan({ studyPlan, grades, futureCourses, acSync })
    : null;

  const isPlaceholderGenCourse = (fc: FutureCourse): boolean =>
    Boolean(fc.isGenElective) ||
    (!fc.courseCode && /通识选修|gen\.?\s*elective|table\s*1b/i.test(fc.courseName));

  const items: ReconciliationItem[] = [];

  for (const fc of futureCourses) {
    if (dismissedSet.has(fc.id)) continue;

    const fcNormCode = normalizeCourseCode(fc.courseCode);
    const fcSem = normalizeSemesterCode(fc.semester);
    const fcBaseline = normalizeSemesterCode(fc.baselineSemester);

    // ─── 分支 0：通识选修占位课核销（二月小学期真实选课 / 总通识池已修满） ───
    if (isPlaceholderGenCourse(fc)) {
      // 0a) 同学期已有真实教务课表同步（如二月小学期已选好 2~3 门真实课共 5/6/7 分）
      if (fcSem) {
        const realSameSemCourses = futureCourses.filter(
          (other) =>
            other.id !== fc.id &&
            !isPlaceholderGenCourse(other) &&
            normalizeSemesterCode(other.semester) === fcSem &&
            other.source === 'ac-current'
        );
        if (realSameSemCourses.length > 0) {
          const realCredits = realSameSemCourses.reduce((s, c) => s + c.credits, 0);
          items.push({
            futureCourse: fc,
            kind: 'exact_completed',
            confidence: 'high',
            defaultSelected: true,
            reason: `${formatSemesterLabel(fcSem)} 已同步 ${realSameSemCourses.length} 门真实选课（共 ${realCredits} 学分），建议移除通识占位避免重复计算`,
          });
          continue;
        }
      }

      // 0b) 培养方案通识总池已由实际成绩全部修满（如 5+7+6=18 或 5+7+7=19 >= 18）
      if (
        evalPlan &&
        evalPlan.genElectiveSummary.totalRequiredCredits > 0 &&
        evalPlan.genElectiveSummary.completedCredits >=
          evalPlan.genElectiveSummary.totalRequiredCredits
      ) {
        items.push({
          futureCourse: fc,
          kind: 'exact_completed',
          confidence: 'high',
          defaultSelected: true,
          reason: `通识选修总学分已修满（已修 ${evalPlan.genElectiveSummary.completedCredits} / 要求 ${evalPlan.genElectiveSummary.totalRequiredCredits} 学分），可清理此占位课`,
        });
        continue;
      }
    }

    if (grades.length === 0) continue;

    // ─── 分支 1：有课程代码的精确对账 ───
    if (fcNormCode) {
      const matchingGrades = grades.filter(
        (g) =>
          g.gradeStatus !== 'excluded_transfer' &&
          expandCourseCodes(g.courseCode).includes(fcNormCode)
      );

      if (matchingGrades.length > 0) {
        // 若是「转学分/免修课重修拿绩点」，只检查是否已出现真正的计绩点成绩（isGradeCountedInCGPA）
        if (fc.isRetake && fc.isTransferRetake) {
          const gradedMatch = matchingGrades.find((g) => isGradeCountedInCGPA(g));
          if (gradedMatch) {
            items.push({
              futureCourse: fc,
              kind: 'exact_completed',
              confidence: 'high',
              defaultSelected: true,
              matchedGrade: gradedMatch,
              reason: `转学分重修已出正式绩点：${gradedMatch.courseName}（${gradedMatch.gradePoint.toFixed(
                1
              )}${gradedMatch.semester ? ` · ${formatSemesterLabel(gradedMatch.semester)}` : ''}）`,
            });
          }
          continue;
        }

        // 取最新学期的成绩记录（若无学期则取最高绩点）
        const latestMatch = matchingGrades.reduce((best, cur) => {
          const semDiff = compareSemesters(cur.semester, best.semester);
          if (semDiff !== 0) return semDiff > 0 ? cur : best;
          return cur.gradePoint > best.gradePoint ? cur : best;
        });

        if (fc.isRetake) {
          // 重修保护逻辑：只有当成绩单里出现了「晚于原快照学期」或「等于目标学期」的新成绩，才认为重修已完成
          const snapSem = normalizeSemesterCode(fc.originalGradeSnapshot?.semester);
          const matchSem = normalizeSemesterCode(latestMatch.semester);
          const hasNewerSemesterGrade =
            (snapSem && matchSem && compareSemesters(matchSem, snapSem) > 0) ||
            (fcSem && matchSem && compareSemesters(matchSem, fcSem) >= 0 && (!snapSem || compareSemesters(matchSem, snapSem) > 0));
          const gradeImprovedWithoutSem =
            !snapSem &&
            fc.originalGradeSnapshot &&
            latestMatch.gradePoint !== fc.originalGradeSnapshot.gradePoint;

          if (hasNewerSemesterGrade || gradeImprovedWithoutSem) {
            items.push({
              futureCourse: fc,
              kind: 'exact_completed',
              confidence: 'high',
              defaultSelected: true,
              matchedGrade: latestMatch,
              reason: `重修已出新成绩：${latestMatch.courseName}（${latestMatch.gradePoint.toFixed(1)}${
                latestMatch.semester ? ` · ${formatSemesterLabel(latestMatch.semester)}` : ''
              }）`,
            });
          }
          // 否则这是用户正在进行的有效重修规划，跳过不标记
          continue;
        } else {
          // 非重修课程命中成绩单 → 已修完（含转学分 / Pass / 免修）
          const statusNote = !isGradeCountedInCGPA(latestMatch)
            ? latestMatch.rawGradeText ||
              (latestMatch.gradeStatus === 'credit_transfer'
                ? '转学分'
                : latestMatch.gradeStatus === 'exempt'
                ? '免修'
                : 'Pass')
            : latestMatch.gradePoint.toFixed(1);
          items.push({
            futureCourse: fc,
            kind: 'exact_completed',
            confidence: 'high',
            defaultSelected: true,
            matchedGrade: latestMatch,
            reason: `成绩表中已有该课程记录：${latestMatch.courseName}（${statusNote}${
              latestMatch.semester ? ` · ${formatSemesterLabel(latestMatch.semester)}` : ''
            }）`,
          });
          continue;
        }
      }
    }

    // ─── 分支 2：按学期先后判断过期（兼容延修课：若添加时原学期已过，不误报） ───
    if (fcSem) {
      const wasFutureWhenAdded =
        !fcBaseline || compareSemesters(fcSem, fcBaseline) > 0;
      const semAlreadyGraded =
        gradedSemesters.has(fcSem) ||
        (latestGradedSem && compareSemesters(fcSem, latestGradedSem) < 0);
      const behindCurrentAcSem =
        currentAcSem && compareSemesters(fcSem, currentAcSem) < 0;

      if ((fc.source === 'ac-current' || wasFutureWhenAdded) && (semAlreadyGraded || behindCurrentAcSem)) {
        items.push({
          futureCourse: fc,
          kind: 'semester_passed',
          confidence: 'high',
          defaultSelected: true,
          reason: behindCurrentAcSem
            ? `所属学期 ${formatSemesterLabel(fcSem)} 早于当前教务学期 ${formatSemesterLabel(
                currentAcSem
              )}`
            : `所属学期 ${formatSemesterLabel(fcSem)} 已有实际成绩入库`,
        });
        continue;
      }
    }

    // ─── 分支 3：无课程代码（或代码未命中）的模糊名称/缩写 + 学分对账 ───
    // 专门识别用户手打的 "Thesis" / "SE" / "ARM" 等历史遗留未来课程
    if (!fc.isRetake) {
      let bestMatch: { grade: Grade; score: number; reason: string } | null = null;
      for (const g of grades) {
        if (g.gradeStatus === 'excluded_transfer') continue;
        // 如果 futureCourse 有明确未来学期（晚于成绩学期），不误判
        const gSem = normalizeSemesterCode(g.semester);
        if (fcSem && gSem && compareSemesters(fcSem, gSem) > 0) continue;

        const creditsEqual = Math.abs(g.credits - fc.credits) < 0.01;
        const sim = matchCourseNameSimilarity(fc.courseName, g.courseName, creditsEqual);
        if (sim && (!bestMatch || sim.score > bestMatch.score)) {
          bestMatch = { grade: g, score: sim.score, reason: sim.reason };
        }
      }

      // 若按 bestGradeByCode 再兜底检查一下（当 fcNormCode 为空时上面已遍历全部 grades）
      if (bestMatch && bestMatch.score >= 0.8) {
        const g = bestMatch.grade;
        items.push({
          futureCourse: fc,
          kind: 'fuzzy_completed',
          confidence: bestMatch.score >= 0.9 ? 'high' : 'medium',
          defaultSelected: bestMatch.score >= 0.82,
          matchedGrade: g,
          reason: `${bestMatch.reason} → 已出成绩「${g.courseName}${
            g.courseCode ? ` ${g.courseCode}` : ''
          }」（${g.gradePoint.toFixed(1)}${
            g.semester ? ` · ${formatSemesterLabel(g.semester)}` : ''
          }）`,
        });
        continue;
      }
    }

    // ─── 分支 4：跨学期陈旧的手动添加课程提醒 ───
    if (
      fc.source === 'manual' &&
      fcBaseline &&
      latestGradedSem &&
      compareSemesters(latestGradedSem, fcBaseline) > 0
    ) {
      items.push({
        futureCourse: fc,
        kind: 'stale_manual',
        confidence: 'low',
        defaultSelected: false,
        reason: `添加于 ${formatSemesterLabel(
          fcBaseline
        )} 学期，当前成绩库已更新至 ${formatSemesterLabel(
          latestGradedSem
        )}，请确认是否仍属于未来课程`,
      });
    }
  }

  // 高置信度排前面，便于用户审阅
  const order = { high: 0, medium: 1, low: 2 };
  items.sort((a, b) => order[a.confidence] - order[b.confidence]);

  // 避免未使用的局部变量警告
  void bestGradeByCode;

  return items;
}

/**
 * 动态评估 Study Plan：结合当前 grades、futureCourses 与教务当前学期，
 * 自动推导出每个学期、每门课、每个 N选M 选修组和通识学分池的实时状态。
 */
export function evaluateStudyPlan(params: {
  studyPlan: StudyPlan;
  grades: Grade[];
  futureCourses: FutureCourse[];
  acSync?: AcSyncState;
}): EvaluatedStudyPlan {
  const { studyPlan, grades, futureCourses, acSync } = params;

  const latestGradedSem = getLatestGradedSemester(grades);
  const currentAcSem = normalizeSemesterCode(acSync?.currentSemester);
  const bestGradeByCode = buildBestGradeByCode(grades);
  const gradeById = new Map(grades.map((g) => [g.id, g]));
  const equivalencies = studyPlan.equivalencies || {};

  // 建立 规范化课程名 → 成绩 的兜底索引（用于无代码或手动录入的成绩；跳过原专业未转入课）
  const bestGradeByName = new Map<string, Grade>();
  for (const g of grades) {
    if (g.gradeStatus === 'excluded_transfer') continue;
    const k = g.courseName.trim().toLowerCase();
    const existing = bestGradeByName.get(k);
    if (!existing) {
      bestGradeByName.set(k, g);
    } else {
      const curGraded = isGradeCountedInCGPA(g);
      const exGraded = isGradeCountedInCGPA(existing);
      if ((curGraded && !exGraded) || (curGraded === exGraded && g.gradePoint > existing.gradePoint)) {
        bestGradeByName.set(k, g);
      }
    }
  }

  // 建立已选中（未取消选中）的 futureCourses 索引
  const futureByCode = new Map<string, FutureCourse>();
  const futureByName = new Map<string, FutureCourse>();
  for (const fc of futureCourses) {
    if (fc.excluded) continue;
    const code = normalizeCourseCode(fc.courseCode);
    if (code) futureByCode.set(code, fc);
    futureByName.set(fc.courseName.trim().toLowerCase(), fc);
  }

  // 第一遍：匹配所有非通识占位课，记录哪些 grade / futureCourse 已被命名课程认领
  const claimedGradeKeys = new Set<string>();
  const claimedGradeIds = new Set<string>();
  const claimedFutureIds = new Set<string>();
  const getGradeIdentity = (g: Grade) =>
    normalizeCourseCode(g.courseCode) || g.courseName.trim().toLowerCase();

  const findGradeForPlanCourse = (
    course: StudyPlanCourse
  ): { grade: Grade; isEquivalency: boolean } | undefined => {
    // 1) 优先查转专业异代码等效学分映射
    const mappedGradeId = equivalencies[course.id];
    if (mappedGradeId) {
      const mapped = gradeById.get(mappedGradeId);
      if (mapped && mapped.gradeStatus !== 'excluded_transfer') {
        return { grade: mapped, isEquivalency: true };
      }
    }
    // 2) 按规范化课程代码匹配
    const codes =
      course.normalizedCodes.length > 0
        ? course.normalizedCodes
        : expandCourseCodes(course.courseCode);
    for (const code of codes) {
      const g = bestGradeByCode.get(code);
      if (g) return { grade: g, isEquivalency: false };
    }
    // 3) 按课程名称精确匹配兜底
    const byName = bestGradeByName.get(course.courseName.trim().toLowerCase());
    if (byName) return { grade: byName, isEquivalency: false };
    return undefined;
  };

  const findFutureForPlanCourse = (course: StudyPlanCourse): FutureCourse | undefined => {
    const codes =
      course.normalizedCodes.length > 0
        ? course.normalizedCodes
        : expandCourseCodes(course.courseCode);
    for (const code of codes) {
      const fc = futureByCode.get(code);
      if (fc) return fc;
    }
    return futureByName.get(course.courseName.trim().toLowerCase());
  };

  // 提取专业方案覆盖的学期范围、通识学期集合与专业代码前缀（防止只导部分学期时把往年专业课误判成通识课）
  const genElectiveSemCodes = new Set<string>();
  const majorPrefixes = new Set<string>();
  let earliestPlanSem = '';

  for (const sem of studyPlan.semesters) {
    const sc = normalizeSemesterCode(sem.semesterCode);
    if (sc && (!earliestPlanSem || compareSemesters(sc, earliestPlanSem) < 0)) {
      earliestPlanSem = sc;
    }
    for (const course of sem.courses) {
      if (course.kind === 'gen-elective') {
        if (sc) genElectiveSemCodes.add(sc);
        continue;
      }
      const gm = findGradeForPlanCourse(course);
      if (gm) {
        claimedGradeKeys.add(getGradeIdentity(gm.grade));
        claimedGradeIds.add(gm.grade.id);
      }
      const fc = findFutureForPlanCourse(course);
      if (fc) claimedFutureIds.add(fc.id);

      const codes =
        course.normalizedCodes.length > 0
          ? course.normalizedCodes
          : expandCourseCodes(course.courseCode);
      for (const c of codes) {
        const m = c.match(/^([A-Z]{2,4})/);
        if (m) majorPrefixes.add(m[1]);
      }
    }
  }

  const isPartialPlan = studyPlan.semesters.length < 6;
  const isShortFebSemester = (sem?: string) => {
    const norm = normalizeSemesterCode(sem);
    return norm.length === 6 && norm.endsWith('02');
  };
  const getCodePrefix = (code?: string) => {
    const norm = normalizeCourseCode(code);
    const m = norm.match(/^([A-Z]{2,4})/);
    return m ? m[1] : '';
  };

  // 计算成绩单里未被命名培养方案认领的有效已完成通识选修课
  // （排除 excluded_transfer 原专业未转入课程，保留 pass_fail / credit_transfer / exempt / graded 及格课）
  const uniqueEffectiveGrades = new Map<string, Grade>();
  for (const g of grades) {
    if (g.gradeStatus === 'excluded_transfer') continue;
    const k = getGradeIdentity(g);
    const existing = uniqueEffectiveGrades.get(k);
    if (!existing) {
      uniqueEffectiveGrades.set(k, g);
    } else {
      const curGraded = isGradeCountedInCGPA(g);
      const exGraded = isGradeCountedInCGPA(existing);
      if ((curGraded && !exGraded) || (curGraded === exGraded && g.gradePoint > existing.gradePoint)) {
        uniqueEffectiveGrades.set(k, g);
      }
    }
  }

  const unclaimedGrades: Grade[] = [];
  const genCompletedCourses: Grade[] = [];
  for (const [k, g] of uniqueEffectiveGrades.entries()) {
    if (claimedGradeKeys.has(k) || claimedGradeIds.has(g.id)) continue;
    if (!isGradeCompletedForPlan(g)) continue;

    unclaimedGrades.push(g);

    const gSem = normalizeSemesterCode(g.semester);
    const prefix = getCodePrefix(g.courseCode);

    if (!isPartialPlan) {
      genCompletedCourses.push(g);
    } else {
      const inGenSem = Boolean(gSem && genElectiveSemCodes.has(gSem));
      const isFebShortInRange =
        isShortFebSemester(gSem) &&
        (!earliestPlanSem || compareSemesters(gSem, earliestPlanSem) >= 0);
      const isExplicitGenCode = prefix === 'GEN' || prefix === 'GE';
      const isNonMajorInPlanRange =
        Boolean(prefix && !majorPrefixes.has(prefix)) &&
        (!earliestPlanSem || !gSem || compareSemesters(gSem, earliestPlanSem) >= 0);

      if (inGenSem || isFebShortInRange || isExplicitGenCode || isNonMajorInPlanRange) {
        genCompletedCourses.push(g);
      }
    }
  }

  genCompletedCourses.sort((a, b) => compareSemesters(a.semester, b.semester));
  const unmatchedGenElectiveCreditsUsed = genCompletedCourses.reduce(
    (sum, g) => sum + g.credits,
    0
  );

  // 同样识别 futureCourses 里正在修 / 已选中的通识选修课（含二月小学期从教务同步进来的真实多门课 & 通识占位课）
  const genInProgressCourses: FutureCourse[] = [];
  for (const fc of futureCourses) {
    if (fc.excluded) continue;
    if (claimedFutureIds.has(fc.id)) continue;
    // 若重修已有旧成绩，不作为新通识学分重复计入
    if (fc.isRetake) continue;

    const fcSem = normalizeSemesterCode(fc.semester);
    const prefix = getCodePrefix(fc.courseCode);
    const isExplicitPlaceholder =
      Boolean(fc.isGenElective) ||
      (!fc.courseCode && /通识选修|gen\.?\s*elective|table\s*1b/i.test(fc.courseName));
    const inGenSem = Boolean(fcSem && (genElectiveSemCodes.has(fcSem) || isShortFebSemester(fcSem)));
    const isUnclaimedAc = fc.source === 'ac-current' && (!isPartialPlan || !prefix || !majorPrefixes.has(prefix));

    if (isExplicitPlaceholder || inGenSem || isUnclaimedAc || prefix === 'GEN' || prefix === 'GE') {
      genInProgressCourses.push(fc);
    }
  }
  const genInProgressCreditsTotal = genInProgressCourses.reduce(
    (sum, c) => sum + c.credits,
    0
  );

  // 全局通识学分池按时间顺序核减：既支持每学期展示实修明细（如 2402=5分, 2502=7分），
  // 又能跨学期自动拉通互补（5 + 7 = 12 刚好抵满 6 + 6），并计入在修学分防止重复载入！
  let remainingCompletedGenPool = unmatchedGenElectiveCreditsUsed;
  let remainingInProgressGenPool = genInProgressCreditsTotal;

  // 第二遍：逐学期评估每门课与选修组状态
  let totalPlanCredits = 0;
  let totalCompletedCredits = 0;
  let totalInProgressCredits = 0;
  let totalRemainingCredits = 0;
  let totalInProgressGpaCredits = 0;
  let totalRemainingGpaCredits = 0;
  let totalRemainingPassFailCredits = 0;
  let totalGenElectivePlanCredits = 0;

  const evaluatedSemesters: EvaluatedStudyPlanSemester[] = studyPlan.semesters.map((sem) => {
    const semCode = normalizeSemesterCode(sem.semesterCode);
    const isCurrentSemester = Boolean(
      semCode && currentAcSem && semCode === currentAcSem
    );
    const isPastSemester = Boolean(
      semCode &&
        ((currentAcSem && compareSemesters(semCode, currentAcSem) < 0) ||
          (!currentAcSem && latestGradedSem && compareSemesters(semCode, latestGradedSem) <= 0))
    );

    // 先做单课初步状态判定
    const evalCourses: EvaluatedStudyPlanCourse[] = sem.courses.map((course) => {
      if (course.kind === 'gen-elective') {
        totalGenElectivePlanCredits += course.credits;

        const coveredByCompleted = Math.min(course.credits, remainingCompletedGenPool);
        remainingCompletedGenPool = Math.max(0, remainingCompletedGenPool - coveredByCompleted);

        const afterCompletedLeft = Math.max(0, course.credits - coveredByCompleted);
        const coveredByInProgress = Math.min(afterCompletedLeft, remainingInProgressGenPool);
        remainingInProgressGenPool = Math.max(0, remainingInProgressGenPool - coveredByInProgress);

        const left = Math.max(
          0,
          Math.round((course.credits - coveredByCompleted - coveredByInProgress) * 10) / 10
        );

        const semGenGrades = semCode
          ? genCompletedCourses.filter((g) => normalizeSemesterCode(g.semester) === semCode)
          : [];
        const semGenFutures = semCode
          ? genInProgressCourses.filter((fc) => normalizeSemesterCode(fc.semester) === semCode)
          : [];

        const status: StudyPlanCourseStatus =
          coveredByCompleted >= course.credits - 0.01
            ? 'completed'
            : left === 0
            ? 'in_progress'
            : 'remaining';

        return {
          course,
          status,
          matchedGenGrades: semGenGrades,
          matchedGenFutureCourses: semGenFutures,
          genCompletedCredits: Math.round(coveredByCompleted * 10) / 10,
          genInProgressCredits: Math.round(coveredByInProgress * 10) / 10,
          remainingGenCredits: left,
        };
      }

      const gradeMatch = findGradeForPlanCourse(course);
      const matchedGrade = gradeMatch?.grade;
      const isEquivalencyMatch = gradeMatch?.isEquivalency;
      const matchedFuture = findFutureForPlanCourse(course);

      // 计算修读进度偏差（提前修 / 延修 / 按原计划）
      const computeVariance = (actualSem?: string): ScheduleVariance | undefined => {
        const normActual = normalizeSemesterCode(actualSem);
        if (!semCode || !normActual) return undefined;
        const diff = compareSemesters(normActual, semCode);
        if (diff < 0) return 'early';
        if (diff > 0) return 'deferred';
        return 'on_track';
      };

      if (matchedGrade && isGradeCompletedForPlan(matchedGrade)) {
        const actualSem = normalizeSemesterCode(matchedGrade.semester) || undefined;
        return {
          course,
          status: 'completed',
          matchedGrade,
          matchedFutureCourse: matchedFuture,
          isEquivalencyMatch,
          scheduleVariance: computeVariance(actualSem),
          actualSemester: actualSem,
        };
      }
      if (matchedFuture) {
        const actualSem = normalizeSemesterCode(matchedFuture.semester) || undefined;
        const variance =
          computeVariance(actualSem) || (isPastSemester ? 'deferred' : 'on_track');
        return {
          course,
          status: 'in_progress',
          matchedGrade,
          matchedFutureCourse: matchedFuture,
          isEquivalencyMatch,
          scheduleVariance: variance,
          actualSemester: actualSem,
        };
      }
      return {
        course,
        status: 'remaining',
        matchedGrade,
        scheduleVariance: isPastSemester ? 'deferred' : 'on_track',
      };
    });

    // 评估选修组（N 选 M）
    const evaluatedGroups: EvaluatedElectiveGroup[] = sem.electiveGroups.map((group) => {
      const groupCourses = evalCourses.filter((ec) => ec.course.electiveGroupId === group.id);
      const completedCount = groupCourses.filter((ec) => ec.status === 'completed').length;
      const inProgressCount = groupCourses.filter((ec) => ec.status === 'in_progress').length;
      const satisfied = completedCount >= group.pickCount;

      if (satisfied) {
        for (const ec of groupCourses) {
          if (ec.status === 'remaining') {
            ec.status = 'elective_satisfied';
          }
        }
      }

      const slotsLeft = Math.max(0, group.pickCount - completedCount - inProgressCount);
      let effectiveRemainingCredits = 0;
      if (slotsLeft > 0) {
        const unpicked = groupCourses
          .filter((ec) => ec.status === 'remaining')
          .slice(0, slotsLeft);
        effectiveRemainingCredits = unpicked.reduce((s, ec) => s + ec.course.credits, 0);
      }

      return {
        group,
        courses: groupCourses,
        completedCount,
        inProgressCount,
        satisfied,
        effectiveRemainingCredits,
      };
    });

    // 汇总本学期学分（注意：选修组按 pickCount 计入计划总学分与剩余学分，不重复加全部候选课）
    const groupIds = new Set(sem.electiveGroups.map((g) => g.id));
    let semCompleted = 0;
    let semInProgress = 0;
    let semRemaining = 0;
    let semPlanCredits = 0;

    for (const ec of evalCourses) {
      const passFail = ec.course.kind !== 'gen-elective' && isPassFailCourse(ec.course);

      if (ec.course.electiveGroupId && groupIds.has(ec.course.electiveGroupId)) {
        if (ec.status === 'completed') semCompleted += ec.course.credits;
        else if (ec.status === 'in_progress') {
          semInProgress += ec.course.credits;
          if (passFail) totalRemainingPassFailCredits += ec.course.credits;
          else totalInProgressGpaCredits += ec.course.credits;
        }
        continue;
      }

      semPlanCredits += ec.course.credits;
      if (ec.course.kind === 'gen-elective') {
        const comp = ec.genCompletedCredits ?? 0;
        const prog = ec.genInProgressCredits ?? 0;
        const left = ec.remainingGenCredits ?? ec.course.credits;
        semCompleted += comp;
        semInProgress += prog;
        semRemaining += left;
        totalInProgressGpaCredits += prog;
        totalRemainingGpaCredits += left;
      } else if (ec.status === 'completed') {
        semCompleted += ec.course.credits;
      } else if (ec.status === 'in_progress') {
        semInProgress += ec.course.credits;
        if (passFail) totalRemainingPassFailCredits += ec.course.credits;
        else totalInProgressGpaCredits += ec.course.credits;
      } else {
        semRemaining += ec.course.credits;
        if (passFail) totalRemainingPassFailCredits += ec.course.credits;
        else totalRemainingGpaCredits += ec.course.credits;
      }
    }

    for (const eg of evaluatedGroups) {
      semRemaining += eg.effectiveRemainingCredits;
      totalRemainingGpaCredits += eg.effectiveRemainingCredits;
      const groupTarget =
        eg.group.targetCredits ??
        eg.courses
          .slice(0, eg.group.pickCount)
          .reduce((sum, ec) => sum + ec.course.credits, 0);
      semPlanCredits += groupTarget;
    }

    totalPlanCredits += sem.totalCredits ?? semPlanCredits;
    totalCompletedCredits += semCompleted;
    totalInProgressCredits += semInProgress;
    totalRemainingCredits += semRemaining;

    return {
      semester: sem,
      courses: evalCourses,
      electiveGroups: evaluatedGroups,
      completedCredits: Math.round(semCompleted * 10) / 10,
      inProgressCredits: Math.round(semInProgress * 10) / 10,
      remainingCredits: Math.round(semRemaining * 10) / 10,
      isPastSemester,
      isCurrentSemester,
    };
  });

  // 按课程类别汇总学分进度（Common Core / Major Core / Major Elective / Compulsory / Gen. Elective / Ind. Training）
  const categoryMap = new Map<string, CategoryCreditSummary>();
  const normalizeCat = (raw?: string, kind?: StudyPlanCourse['kind']): string => {
    if (kind === 'gen-elective') return 'Gen. Elective';
    const t = (raw || '').trim();
    if (!t) return kind === 'elective' ? 'Major Elective' : 'Major Core';
    if (/common\s+core/i.test(t)) return 'Common Core';
    if (/major\s+core/i.test(t)) return 'Major Core';
    if (/major\s+elective/i.test(t)) return 'Major Elective';
    if (/compulsory|mpu/i.test(t)) return 'Compulsory (MPU)';
    if (/gen\.?\s*elective/i.test(t)) return 'Gen. Elective';
    if (/ind\.?\s*training|research/i.test(t)) return 'Ind. Training & Research';
    return t;
  };
  const addCat = (
    cat: string,
    delta: { total?: number; completed?: number; inProgress?: number; remaining?: number }
  ) => {
    const existing = categoryMap.get(cat) || {
      category: cat,
      totalCredits: 0,
      completedCredits: 0,
      inProgressCredits: 0,
      remainingCredits: 0,
    };
    existing.totalCredits += delta.total || 0;
    existing.completedCredits += delta.completed || 0;
    existing.inProgressCredits += delta.inProgress || 0;
    existing.remainingCredits += delta.remaining || 0;
    categoryMap.set(cat, existing);
  };

  for (const es of evaluatedSemesters) {
    const groupIds = new Set(es.semester.electiveGroups.map((g) => g.id));
    for (const ec of es.courses) {
      const cat = normalizeCat(ec.course.classification, ec.course.kind);
      if (ec.course.electiveGroupId && groupIds.has(ec.course.electiveGroupId)) {
        if (ec.status === 'completed') addCat(cat, { completed: ec.course.credits });
        else if (ec.status === 'in_progress') addCat(cat, { inProgress: ec.course.credits });
        continue;
      }
      if (ec.course.kind === 'gen-elective') {
        addCat(cat, {
          total: ec.course.credits,
          completed: ec.genCompletedCredits ?? 0,
          inProgress: ec.genInProgressCredits ?? 0,
          remaining: ec.remainingGenCredits ?? ec.course.credits,
        });
      } else {
        addCat(cat, {
          total: ec.course.credits,
          completed: ec.status === 'completed' ? ec.course.credits : 0,
          inProgress: ec.status === 'in_progress' ? ec.course.credits : 0,
          remaining: ec.status === 'remaining' ? ec.course.credits : 0,
        });
      }
    }
    for (const eg of es.electiveGroups) {
      const firstCat = normalizeCat(eg.courses[0]?.course.classification, 'elective');
      const target =
        eg.group.targetCredits ??
        eg.courses
          .slice(0, eg.group.pickCount)
          .reduce((s, ec) => s + ec.course.credits, 0);
      addCat(firstCat, {
        total: target,
        remaining: eg.effectiveRemainingCredits,
      });
    }
  }

  const categorySummary = Array.from(categoryMap.values()).map((c) => ({
    ...c,
    totalCredits: Math.round(c.totalCredits * 10) / 10,
    completedCredits: Math.round(c.completedCredits * 10) / 10,
    inProgressCredits: Math.round(c.inProgressCredits * 10) / 10,
    remainingCredits: Math.round(c.remainingCredits * 10) / 10,
  }));

  const genRemainingPoolCredits = Math.max(
    0,
    Math.round(
      (totalGenElectivePlanCredits - unmatchedGenElectiveCreditsUsed - genInProgressCreditsTotal) * 10
    ) / 10
  );

  return {
    plan: studyPlan,
    semesters: evaluatedSemesters,
    totalPlanCredits: Math.round(totalPlanCredits * 10) / 10,
    completedCredits: Math.round(totalCompletedCredits * 10) / 10,
    inProgressCredits: Math.round(totalInProgressCredits * 10) / 10,
    remainingCredits: Math.round(totalRemainingCredits * 10) / 10,
    inProgressGpaCredits: Math.round(totalInProgressGpaCredits * 10) / 10,
    remainingGpaCredits: Math.round(totalRemainingGpaCredits * 10) / 10,
    remainingPassFailCredits: Math.round(totalRemainingPassFailCredits * 10) / 10,
    unmatchedGenElectiveCreditsUsed: Math.round(unmatchedGenElectiveCreditsUsed * 10) / 10,
    totalGenElectivePlanCredits: Math.round(totalGenElectivePlanCredits * 10) / 10,
    genElectiveSummary: {
      totalRequiredCredits: Math.round(totalGenElectivePlanCredits * 10) / 10,
      completedCredits: Math.round(unmatchedGenElectiveCreditsUsed * 10) / 10,
      inProgressCredits: Math.round(genInProgressCreditsTotal * 10) / 10,
      remainingCredits: genRemainingPoolCredits,
      completedCourses: genCompletedCourses,
      inProgressCourses: genInProgressCourses,
    },
    categorySummary,
    unclaimedGrades,
  };
}
