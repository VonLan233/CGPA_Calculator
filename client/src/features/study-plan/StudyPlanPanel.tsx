import { useState, useMemo } from 'react';
import { v4 as uuidv4 } from 'uuid';
import type {
  AcSyncState,
  FutureCourse,
  Grade,
  GradeStatus,
  StudyPlan,
  StudyPlanCourse,
} from '../../types/grade';
import {
  formatSemesterLabel,
  isGradeCountedInCGPA,
  isPassFailCourse,
  isPassFailGradeFailed,
  normalizeSemesterCode,
} from '../../types/grade';
import {
  evaluateStudyPlan,
  getLatestGradedSemester,
  suggestTargetSemesterForDeferred,
  type EvaluatedStudyPlanSemester,
} from '../../utils/courseReconciliation';

interface StudyPlanPanelProps {
  studyPlan: StudyPlan | null;
  grades: Grade[];
  futureCourses: FutureCourse[];
  acSync: AcSyncState;
  onOpenImport: () => void;
  onClearPlan: () => void;
  onAddCoursesToFuture: (courses: FutureCourse[]) => { added: FutureCourse[]; skipped: number };
  onSetFutureCourseExcluded: (id: string, excluded: boolean) => void;
  onSetFutureCoursesExcluded: (ids: string[], excluded: boolean) => void;
  onSetEquivalency: (planCourseId: string, gradeId: string | null) => void;
  onUpdateGradeStatus: (gradeId: string, status: GradeStatus) => void;
}

export function StudyPlanPanel({
  studyPlan,
  grades,
  futureCourses,
  acSync,
  onOpenImport,
  onClearPlan,
  onAddCoursesToFuture,
  onSetFutureCourseExcluded,
  onSetFutureCoursesExcluded,
  onSetEquivalency,
  onUpdateGradeStatus,
}: StudyPlanPanelProps) {
  const [expanded, setExpanded] = useState(false);
  const [selectedSemId, setSelectedSemId] = useState<string | null>(null);
  const [showGenPoolDetails, setShowGenPoolDetails] = useState(false);
  const [showCategoryBreakdown, setShowCategoryBreakdown] = useState(false);
  const [linkingCourseId, setLinkingCourseId] = useState<string | null>(null);
  const [linkMarkAsCT, setLinkMarkAsCT] = useState(true);
  const [feedback, setFeedback] = useState<string | null>(null);

  const evaluated = useMemo(() => {
    if (!studyPlan) return null;
    return evaluateStudyPlan({ studyPlan, grades, futureCourses, acSync });
  }, [studyPlan, grades, futureCourses, acSync]);

  // 默认选中第一个有剩余待修课的学期
  const activeSemester: EvaluatedStudyPlanSemester | null = useMemo(() => {
    if (!evaluated || evaluated.semesters.length === 0) return null;
    if (selectedSemId) {
      const found = evaluated.semesters.find((s) => s.semester.id === selectedSemId);
      if (found) return found;
    }
    return (
      evaluated.semesters.find((s) => s.isCurrentSemester) ||
      evaluated.semesters.find((s) => s.remainingCredits > 0) ||
      evaluated.semesters[evaluated.semesters.length - 1]
    );
  }, [evaluated, selectedSemId]);

  const toFutureCourse = (
    course: StudyPlanCourse,
    planSemesterCode: string,
    overrideCredits?: number
  ): FutureCourse => {
    const baseline = getLatestGradedSemester(grades);
    const { targetSemester, isDeferred } = suggestTargetSemesterForDeferred({
      planSemesterCode,
      studyPlan,
      grades,
      acSync,
    });

    return {
      id: uuidv4(),
      courseName:
        course.kind === 'gen-elective'
          ? `通识选修（${formatSemesterLabel(targetSemester || planSemesterCode) || 'Study Plan'}）`
          : course.courseName,
      courseCode: course.kind === 'gen-elective' ? undefined : course.courseCode || undefined,
      credits: overrideCredits ?? course.credits,
      estimatedDifficulty: 'medium',
      source: 'study-plan',
      semester: targetSemester || undefined,
      plannedSemester: isDeferred && planSemesterCode ? normalizeSemesterCode(planSemesterCode) || planSemesterCode : undefined,
      baselineSemester: baseline || undefined,
      isGenElective: course.kind === 'gen-elective' ? true : undefined,
      isPassFail: course.kind !== 'gen-elective' && isPassFailCourse(course) ? true : undefined,
    };
  };

  /**
   * 为已完成课（普通低分课，或转专业已转学分 CT/免修课）一键加入重修规划
   */
  const handleAddRetakeFromPlan = (
    course: StudyPlanCourse,
    matchedGrade: Grade,
    planSemesterCode: string
  ) => {
    const baseline = getLatestGradedSemester(grades);
    const { targetSemester } = suggestTargetSemesterForDeferred({
      planSemesterCode,
      studyPlan,
      grades,
      acSync,
    });
    const isTransferRetake = !isGradeCountedInCGPA(matchedGrade);

    const retakeCourse: FutureCourse = {
      id: uuidv4(),
      courseName: course.courseName,
      courseCode: course.courseCode || matchedGrade.courseCode || undefined,
      credits: course.credits,
      estimatedDifficulty: 'medium',
      source: 'study-plan',
      semester: targetSemester || undefined,
      plannedSemester: normalizeSemesterCode(planSemesterCode) || undefined,
      baselineSemester: baseline || undefined,
      isRetake: true,
      isTransferRetake,
      originalGradeId: matchedGrade.id,
      originalGradeSnapshot: {
        gradePoint: matchedGrade.gradePoint,
        letterGrade: matchedGrade.letterGrade,
        semester: normalizeSemesterCode(matchedGrade.semester) || undefined,
      },
    };

    const { added } = onAddCoursesToFuture([retakeCourse]);
    if (added.length > 0) {
      setFeedback(
        isTransferRetake
          ? `已将转学分/免修课「${course.courseName}」加入重修规划（重修拿正式绩点后将新增计入 CGPA 分母）`
          : `已将「${course.courseName}」加入重修规划（覆盖原绩点 ${matchedGrade.gradePoint.toFixed(1)}）`
      );
    }
  };

  /**
   * 按常见二月小学期选课习惯将通识总学分拆成多门独立课程（便于分别设置预期绩点）
   */
  const buildSplitGenElectiveCourses = (
    planSemesterCode: string,
    creditSplits: number[]
  ): FutureCourse[] => {
    const baseline = getLatestGradedSemester(grades);
    const { targetSemester, isDeferred } = suggestTargetSemesterForDeferred({
      planSemesterCode,
      studyPlan,
      grades,
      acSync,
    });
    const displaySem = targetSemester || planSemesterCode;
    const semLabel = formatSemesterLabel(displaySem) || '通识池';
    return creditSplits.map((cr, idx) => ({
      id: uuidv4(),
      courseName:
        creditSplits.length === 1
          ? `通识选修（${semLabel}）`
          : `通识选修 #${idx + 1}（${semLabel}）`,
      credits: cr,
      estimatedDifficulty: 'medium' as const,
      source: 'study-plan' as const,
      semester: targetSemester || undefined,
      plannedSemester: isDeferred && planSemesterCode ? normalizeSemesterCode(planSemesterCode) || planSemesterCode : undefined,
      baselineSemester: baseline || undefined,
      isGenElective: true,
    }));
  };

  const defaultGenCreditSplit = (credits: number): number[] => {
    if (credits === 6) return [3, 3];
    if (credits === 5) return [3, 2];
    if (credits === 7) return [3, 2, 2];
    if (credits === 4) return [2, 2];
    return [credits];
  };

  const handleAddGenSplit = (semesterCode: string, splits: number[]) => {
    const courses = buildSplitGenElectiveCourses(semesterCode, splits);
    const { added } = onAddCoursesToFuture(courses);
    const totalCr = splits.reduce((s, n) => s + n, 0);
    if (added.length > 0) {
      setFeedback(
        `已加入 ${added.length} 门通识选修占位（${splits.join('+')} = ${totalCr} 学分），后续同步真实课表或出成绩后将自动提示核销`
      );
    } else {
      setFeedback('对应名称的通识占位课已在规划列表中');
    }
  };

  const handleLoadSemesterRemaining = (evalSem: EvaluatedStudyPlanSemester) => {
    const toAdd: FutureCourse[] = [];
    const semCode = evalSem.semester.semesterCode;

    // 1) 非选修组的待修课（含通识剩余学分，按常见多门课拆分）
    const groupIds = new Set(evalSem.semester.electiveGroups.map((g) => g.id));
    for (const ec of evalSem.courses) {
      if (ec.course.electiveGroupId && groupIds.has(ec.course.electiveGroupId)) continue;
      if (ec.status !== 'remaining') continue;
      if (ec.course.kind === 'gen-elective') {
        const left = ec.remainingGenCredits ?? ec.course.credits;
        if (left > 0) {
          toAdd.push(...buildSplitGenElectiveCourses(semCode, defaultGenCreditSplit(left)));
        }
      } else {
        toAdd.push(toFutureCourse(ec.course, semCode));
      }
    }

    // 2) 选修组：只按剩余需要选修的名额默认挑前 N 门（避免 3 选 2 全部塞进去多算学分）
    for (const eg of evalSem.electiveGroups) {
      const slotsLeft = Math.max(
        0,
        eg.group.pickCount - eg.completedCount - eg.inProgressCount
      );
      if (slotsLeft <= 0) continue;
      const candidates = eg.courses
        .filter((ec) => ec.status === 'remaining')
        .slice(0, slotsLeft);
      for (const ec of candidates) {
        toAdd.push(toFutureCourse(ec.course, semCode));
      }
    }

    if (toAdd.length === 0) {
      setFeedback(`${evalSem.semester.label} 已无待载入的剩余课程`);
      return;
    }

    const { added, skipped } = onAddCoursesToFuture(toAdd);
    setFeedback(
      `已从 ${evalSem.semester.label} 载入 ${added.length} 门待修课${
        skipped > 0 ? `（跳过 ${skipped} 门已在规划中）` : ''
      }`
    );
  };

  const handleLoadAllRemainingToGraduation = () => {
    if (!evaluated) return;
    const toAdd: FutureCourse[] = [];

    for (const evalSem of evaluated.semesters) {
      const semCode = evalSem.semester.semesterCode;
      const groupIds = new Set(evalSem.semester.electiveGroups.map((g) => g.id));

      for (const ec of evalSem.courses) {
        if (ec.course.electiveGroupId && groupIds.has(ec.course.electiveGroupId)) continue;
        if (ec.status !== 'remaining') continue;
        if (ec.course.kind === 'gen-elective') {
          const left = ec.remainingGenCredits ?? ec.course.credits;
          if (left > 0) {
            toAdd.push(...buildSplitGenElectiveCourses(semCode, defaultGenCreditSplit(left)));
          }
        } else {
          toAdd.push(toFutureCourse(ec.course, semCode));
        }
      }

      for (const eg of evalSem.electiveGroups) {
        const slotsLeft = Math.max(
          0,
          eg.group.pickCount - eg.completedCount - eg.inProgressCount
        );
        if (slotsLeft <= 0) continue;
        const candidates = eg.courses
          .filter((ec) => ec.status === 'remaining')
          .slice(0, slotsLeft);
        for (const ec of candidates) {
          toAdd.push(toFutureCourse(ec.course, semCode));
        }
      }
    }

    if (toAdd.length === 0) {
      setFeedback('恭喜！当前培养方案所有待修课程均已完成或已在规划中');
      return;
    }

    const { added, skipped } = onAddCoursesToFuture(toAdd);
    setFeedback(
      `已载入全部剩余待修课 ${added.length} 门（用于毕业总 CGPA 预测）${
        skipped > 0 ? `，跳过 ${skipped} 门已存在` : ''
      }`
    );
  };

  const handleExportJson = () => {
    if (!studyPlan) return;
    const blob = new Blob([JSON.stringify(studyPlan, null, 2)], {
      type: 'application/json',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    const safeIntake = (studyPlan.intake || 'xmum').replace(/[/\\]/g, '-');
    a.href = url;
    a.download = `study-plan-${safeIntake}.json`;
    a.click();
    URL.revokeObjectURL(url);
    setFeedback('已导出 JSON，发给同专业同届同学即可 1 秒导入');
  };

  const gradeBadgeText = (g: Grade): string => {
    if (!isGradeCountedInCGPA(g)) {
      if (g.gradeStatus === 'credit_transfer') return `已转学分 (${g.rawGradeText || 'CT'})`;
      if (g.gradeStatus === 'exempt') return `已免修 (${g.rawGradeText || 'EX'})`;
      if (isPassFailGradeFailed(g.rawGradeText)) return `未通过 (${g.rawGradeText || 'NP'})`;
      return `已通过 (${g.rawGradeText || 'P'})`;
    }
    return `已修 · ${g.gradePoint.toFixed(1)}`;
  };

  // ─── 未导入 Study Plan 时的提醒引导卡片 ───
  if (!studyPlan || !evaluated) {
    return (
      <div className="rounded-2xl bg-gradient-to-br from-amber-50/80 via-white to-primary-50/40 border border-amber-200/80 p-5 shadow-xs">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-start gap-3">
            <div className="w-9 h-9 rounded-xl bg-amber-100 text-amber-700 flex items-center justify-center flex-shrink-0 mt-0.5">
              <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.75}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M12 6.042A8.967 8.967 0 006 3.75c-1.052 0-2.062.18-3 .512v14.25A8.987 8.987 0 016 18c2.305 0 4.408.867 6 2.292m0-14.25a8.966 8.966 0 016-2.292c1.052 0 2.062.18 3 .512v14.25A8.987 8.987 0 0018 18a8.967 8.967 0 00-6 2.292m0-14.25v14.25" />
              </svg>
            </div>
            <div>
              <h3 className="text-sm font-semibold text-gray-900">
                尚未导入专业培养方案（Study Plan）
              </h3>
              <p className="text-xs text-gray-600 mt-1 leading-relaxed">
                如果不导入 Study Plan，手动输入的课程缺少标准课程代码与学期归属，下学期出成绩后容易与已有成绩产生残留冲突。导入你的培养方案后，系统会自动核销已修课程、识别 N 选 M 选修组、处理提前修/延修与转专业转学分，并支持毕业 CGPA 预测。
              </p>
              <p className="text-[11px] text-gray-400 mt-1.5">
                支持 PDF、DOC/DOCX、XLSX/CSV、JSON、图片及剪贴板直接粘贴 · 截图支持单学期、两学期、整学年一排或完整 4 年表
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onOpenImport}
            className="px-4 py-2.5 bg-primary-600 text-white text-sm font-medium rounded-xl hover:bg-primary-700 shadow-xs transition-colors whitespace-nowrap self-start sm:self-center"
          >
            导入 Study Plan
          </button>
        </div>
      </div>
    );
  }

  // ─── 已导入 Study Plan：进度总览 + 可展开学期浏览器 ───
  const progressPct =
    evaluated.totalPlanCredits > 0
      ? Math.min(100, Math.round((evaluated.completedCredits / evaluated.totalPlanCredits) * 100))
      : 0;
  const inProgressPct =
    evaluated.totalPlanCredits > 0
      ? Math.min(
          100 - progressPct,
          Math.round((evaluated.inProgressCredits / evaluated.totalPlanCredits) * 100)
        )
      : 0;

  return (
    <div className="rounded-2xl bg-white border border-gray-200 shadow-sm overflow-hidden">
      {/* 顶部摘要栏 */}
      <div className="p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <div className="flex items-center gap-2 flex-wrap">
              <h3 className="text-base font-semibold text-gray-900">{studyPlan.name}</h3>
              {studyPlan.intake && (
                <span className="px-2 py-0.5 rounded-md text-[11px] font-medium bg-primary-50 text-primary-700">
                  Intake {studyPlan.intake}
                </span>
              )}
              <span className="text-xs text-gray-400">
                {evaluated.semesters.length} 个学期
              </span>
            </div>
            <p className="text-xs text-gray-500 mt-1">
              已修 <span className="font-semibold text-emerald-600">{evaluated.completedCredits}</span> 学分 ·
              规划/在修 <span className="font-semibold text-primary-600">{evaluated.inProgressCredits}</span> 学分 ·
              剩余待修 <span className="font-semibold text-amber-600">{evaluated.remainingCredits}</span> 学分
              （共 {evaluated.totalPlanCredits} 学分）
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleLoadAllRemainingToGraduation}
              className="px-3 py-1.5 text-xs font-medium text-white bg-primary-600 hover:bg-primary-700 rounded-lg transition-colors"
            >
              一键载入全部待修课
            </button>
            <button
              type="button"
              onClick={onOpenImport}
              className="px-3 py-1.5 text-xs font-medium text-gray-700 bg-gray-100 hover:bg-gray-200 rounded-lg transition-colors"
            >
              追加 / 重导
            </button>
            <button
              type="button"
              onClick={handleExportJson}
              className="px-3 py-1.5 text-xs font-medium text-gray-700 bg-gray-100 hover:bg-gray-200 rounded-lg transition-colors"
              title="导出 JSON 分享给同专业同届同学"
            >
              导出 JSON
            </button>
            <button
              type="button"
              onClick={() => setExpanded((v) => !v)}
              className="px-3 py-1.5 text-xs font-medium text-primary-700 bg-primary-50 hover:bg-primary-100 rounded-lg transition-colors"
            >
              {expanded ? '收起方案详情' : '查看各学期课程'}
            </button>
          </div>
        </div>

        {/* 学分进度条 */}
        <div className="mt-3.5">
          <div className="h-2 w-full bg-gray-100 rounded-full overflow-hidden flex">
            <div
              className="bg-emerald-500 h-full transition-all duration-300"
              style={{ width: `${progressPct}%` }}
              title={`已修 ${evaluated.completedCredits} 学分`}
            />
            <div
              className="bg-primary-400 h-full transition-all duration-300"
              style={{ width: `${inProgressPct}%` }}
              title={`规划/在修 ${evaluated.inProgressCredits} 学分`}
            />
          </div>
        </div>

        {feedback && (
          <div className="mt-3 px-3 py-2 bg-emerald-50 border border-emerald-200 rounded-lg flex items-center justify-between">
            <p className="text-xs text-emerald-700">{feedback}</p>
            <button
              type="button"
              onClick={() => setFeedback(null)}
              className="text-xs text-emerald-500 hover:text-emerald-700 ml-2"
            >
              ✕
            </button>
          </div>
        )}
      </div>

      {/* 展开的学期详情浏览器 */}
      {expanded && activeSemester && (
        <div className="border-t border-gray-100 bg-gray-50/40 p-5 space-y-4">
          {/* 按课程类别毕业学分汇总（可折叠） */}
          {evaluated.categorySummary.length > 1 && (
            <div className="rounded-xl bg-white border border-gray-200/90 px-4 py-3">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-gray-700">
                  按课程类别学分达标进度
                </span>
                <button
                  type="button"
                  onClick={() => setShowCategoryBreakdown((v) => !v)}
                  className="text-[11px] font-medium text-primary-600 hover:text-primary-800"
                >
                  {showCategoryBreakdown ? '收起' : '展开明细'}
                </button>
              </div>
              {showCategoryBreakdown && (
                <div className="mt-3 grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2">
                  {evaluated.categorySummary.map((cat) => {
                    const done = cat.remainingCredits === 0;
                    return (
                      <div
                        key={cat.category}
                        className={`p-2.5 rounded-lg border text-xs ${
                          done
                            ? 'bg-emerald-50/60 border-emerald-200/70'
                            : 'bg-gray-50 border-gray-200/70'
                        }`}
                      >
                        <p className="font-medium text-gray-800 truncate" title={cat.category}>
                          {cat.category}
                        </p>
                        <p className="text-[11px] text-gray-500 mt-1">
                          <span className="font-semibold text-emerald-700">
                            {cat.completedCredits}
                          </span>
                          {cat.inProgressCredits > 0 && (
                            <span className="text-primary-600">+{cat.inProgressCredits}</span>
                          )}{' '}
                          / {cat.totalCredits} 分
                        </p>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {/* 通识选修学分池总览（专门处理二月小学期 5/6/7 分多门真实课程跨学期互补） */}
          {evaluated.genElectiveSummary.totalRequiredCredits > 0 && (
            <div className="rounded-xl bg-teal-50/70 border border-teal-200/80 p-3.5 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <p className="text-xs font-semibold text-teal-900">
                    通识选修总学分池（Table 1b / 二月小学期）
                  </p>
                  <p className="text-[11px] text-teal-800/85 mt-0.5">
                    总要求 <span className="font-semibold">{evaluated.genElectiveSummary.totalRequiredCredits}</span> 学分 ·
                    已修 <span className="font-semibold text-emerald-700">{evaluated.genElectiveSummary.completedCredits}</span> 学分（{evaluated.genElectiveSummary.completedCourses.length} 门真实课） ·
                    在修/规划 <span className="font-semibold text-primary-700">{evaluated.genElectiveSummary.inProgressCredits}</span> 学分 ·
                    {evaluated.genElectiveSummary.remainingCredits > 0 ? (
                      <>
                        还差 <span className="font-semibold text-amber-700">{evaluated.genElectiveSummary.remainingCredits}</span> 学分
                      </>
                    ) : (
                      <span className="font-semibold text-emerald-700">已满足总学分要求 ✓</span>
                    )}
                  </p>
                </div>
                {(evaluated.genElectiveSummary.completedCourses.length > 0 ||
                  evaluated.genElectiveSummary.inProgressCourses.length > 0) && (
                  <button
                    type="button"
                    onClick={() => setShowGenPoolDetails((v) => !v)}
                    className="px-2.5 py-1 text-[11px] font-medium text-teal-800 bg-white/80 hover:bg-white border border-teal-200 rounded-lg transition-colors"
                  >
                    {showGenPoolDetails ? '收起真实课程明细' : '查看已计入课程'}
                  </button>
                )}
              </div>

              <p className="text-[11px] text-teal-700/80">
                二月小学期实际常由 2~3 门不同名称的选修课组成（合计 5 / 6 / 7 学分不等），系统自动按总学分池跨学期拉通核减；转专业原专业未转入的课程可在成绩表中标记「原专业未转入」避免误计入通识池。
              </p>

              {showGenPoolDetails && (
                <div className="pt-2 border-t border-teal-200/60 space-y-1.5 text-xs">
                  {evaluated.genElectiveSummary.completedCourses.map((g) => (
                    <div
                      key={g.id}
                      className="flex items-center justify-between bg-white/80 rounded-lg px-3 py-1.5"
                    >
                      <div className="min-w-0">
                        <span className="font-medium text-gray-900">{g.courseName}</span>
                        {g.courseCode && (
                          <span className="ml-1.5 text-[11px] font-mono text-gray-400">
                            {g.courseCode}
                          </span>
                        )}
                        {g.semester && (
                          <span className="ml-1.5 text-[11px] font-mono text-teal-700">
                            {formatSemesterLabel(g.semester)}
                          </span>
                        )}
                      </div>
                      <span className="text-[11px] font-semibold text-emerald-700 flex-shrink-0">
                        {g.credits} 学分 · {isGradeCountedInCGPA(g) ? g.gradePoint.toFixed(1) : g.rawGradeText || 'Pass'}
                      </span>
                    </div>
                  ))}
                  {evaluated.genElectiveSummary.inProgressCourses.map((fc) => (
                    <div
                      key={fc.id}
                      className="flex items-center justify-between bg-white/80 rounded-lg px-3 py-1.5"
                    >
                      <div className="min-w-0">
                        <span className="font-medium text-gray-900">{fc.courseName}</span>
                        {fc.courseCode && (
                          <span className="ml-1.5 text-[11px] font-mono text-gray-400">
                            {fc.courseCode}
                          </span>
                        )}
                        {fc.semester && (
                          <span className="ml-1.5 text-[11px] font-mono text-primary-600">
                            {formatSemesterLabel(fc.semester)}
                          </span>
                        )}
                      </div>
                      <div className="flex items-center gap-2 flex-shrink-0">
                        <span className="text-[11px] font-semibold text-primary-700">
                          {fc.credits} 学分 · {fc.isGenElective ? '占位规划' : '在修'}
                        </span>
                        <button
                          type="button"
                          onClick={() => {
                            onSetFutureCourseExcluded(fc.id, true);
                            setFeedback(`已取消选中「${fc.courseName}」`);
                          }}
                          className="text-[11px] text-gray-500 hover:text-gray-800 underline underline-offset-2"
                        >
                          取消选中
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* 学期切换胶囊 */}
          <div className="flex flex-wrap gap-1.5">
            {evaluated.semesters.map((evalSem) => {
              const isSelected = evalSem.semester.id === activeSemester.semester.id;
              const allDone = evalSem.remainingCredits === 0 && evalSem.inProgressCredits === 0;
              return (
                <button
                  key={evalSem.semester.id}
                  type="button"
                  onClick={() => {
                    setSelectedSemId(evalSem.semester.id);
                    setLinkingCourseId(null);
                  }}
                  className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-all flex items-center gap-1.5 ${
                    isSelected
                      ? 'bg-primary-600 text-white shadow-xs'
                      : allDone
                      ? 'bg-emerald-50 text-emerald-700 border border-emerald-200/70 hover:bg-emerald-100'
                      : evalSem.isCurrentSemester
                      ? 'bg-primary-50 text-primary-700 border border-primary-200 hover:bg-primary-100'
                      : 'bg-white text-gray-600 border border-gray-200 hover:bg-gray-100'
                  }`}
                >
                  <span>
                    {evalSem.semester.semesterCode
                      ? formatSemesterLabel(evalSem.semester.semesterCode)
                      : evalSem.semester.label}
                  </span>
                  {allDone && <span className="text-[10px]">✓</span>}
                  {!allDone && evalSem.remainingCredits > 0 && (
                    <span
                      className={`text-[10px] ${
                        isSelected ? 'text-white/80' : 'text-amber-600'
                      }`}
                    >
                      {evalSem.isPastSemester ? `延修${evalSem.remainingCredits}分` : `剩${evalSem.remainingCredits}分`}
                    </span>
                  )}
                </button>
              );
            })}
          </div>

          {/* 当前选中学期明细 */}
          <div className="bg-white rounded-xl border border-gray-200 overflow-hidden">
            <div className="px-4 py-3 border-b border-gray-100 flex flex-wrap items-center justify-between gap-2">
              <div>
                <h4 className="text-sm font-semibold text-gray-900">
                  {activeSemester.semester.label}
                </h4>
                <p className="text-[11px] text-gray-400">
                  已修 {activeSemester.completedCredits} 学分 · 规划中 {activeSemester.inProgressCredits} 学分 · 待修 {activeSemester.remainingCredits} 学分
                </p>
              </div>
              <div className="flex items-center gap-2">
                {activeSemester.remainingCredits > 0 && (
                  <button
                    type="button"
                    onClick={() => handleLoadSemesterRemaining(activeSemester)}
                    className="px-3 py-1.5 text-xs font-medium text-primary-700 bg-primary-50 hover:bg-primary-100 rounded-lg transition-colors"
                  >
                    + 载入本学期待修课
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    if (confirm('确定要清除已导入的 Study Plan 吗？')) {
                      onClearPlan();
                    }
                  }}
                  className="px-2.5 py-1.5 text-xs text-red-500 hover:text-red-700 hover:bg-red-50 rounded-lg transition-colors"
                >
                  清除方案
                </button>
              </div>
            </div>

            {activeSemester.electiveGroups.length > 0 && (
              <div className="px-4 py-2 bg-indigo-50/50 border-b border-indigo-100 space-y-1">
                {activeSemester.electiveGroups.map((eg) => (
                  <div
                    key={eg.group.id}
                    className="flex items-center justify-between text-xs text-indigo-800"
                  >
                    <span>
                      选修组：{eg.group.ruleText}（已修 {eg.completedCount}/{eg.group.pickCount}
                      {eg.inProgressCount > 0 ? `，规划中 ${eg.inProgressCount}` : ''}）
                    </span>
                    {eg.satisfied && (
                      <span className="px-2 py-0.5 rounded bg-emerald-100 text-emerald-700 text-[10px] font-semibold">
                        已满足
                      </span>
                    )}
                  </div>
                ))}
              </div>
            )}

            <div className="divide-y divide-gray-100">
              {activeSemester.courses.map((ec) => {
                const {
                  course,
                  status,
                  matchedGrade,
                  matchedFutureCourse,
                  isEquivalencyMatch,
                  scheduleVariance,
                  actualSemester,
                  matchedGenGrades,
                  matchedGenFutureCourses,
                  genCompletedCredits,
                  genInProgressCredits,
                  remainingGenCredits,
                } = ec;
                const semGenActualCredits = (matchedGenGrades || []).reduce(
                  (s, g) => s + g.credits,
                  0
                );
                const semGenFutureCredits = (matchedGenFutureCourses || []).reduce(
                  (s, fc) => s + fc.credits,
                  0
                );
                const isPassFail = course.kind !== 'gen-elective' && isPassFailCourse(course);
                const canOfferRetake =
                  status === 'completed' &&
                  course.kind !== 'gen-elective' &&
                  !isPassFail &&
                  matchedGrade &&
                  matchedGrade.gradeStatus !== 'pass_fail' &&
                  (!isGradeCountedInCGPA(matchedGrade) || matchedGrade.gradePoint < 4.0);
                const isLinkingThis = linkingCourseId === course.id;

                const isPlannableToggle =
                  course.kind !== 'gen-elective' &&
                  (status === 'remaining' || status === 'in_progress');
                const isSelectedInPlan = status === 'in_progress';

                const handleTogglePlanSelection = () => {
                  if (isSelectedInPlan && matchedFutureCourse) {
                    onSetFutureCourseExcluded(matchedFutureCourse.id, true);
                    setFeedback(`已取消选中「${course.courseName}」（已保留在下方列表，随时可重新勾选）`);
                    return;
                  }
                  const fc = toFutureCourse(
                    course,
                    activeSemester.semester.semesterCode
                  );
                  const { added } = onAddCoursesToFuture([fc]);
                  if (added.length > 0) {
                    setFeedback(
                      fc.plannedSemester
                        ? `已选中延修课「${course.courseName}」（自动排至 ${
                            fc.semester ? formatSemesterLabel(fc.semester) : '待定未来学期'
                          }）`
                        : `已选中「${course.courseName}」参与未来规划`
                    );
                  }
                };

                return (
                  <div
                    key={course.id}
                    className={`px-4 py-3 space-y-2 transition-colors ${
                      status === 'elective_satisfied'
                        ? 'opacity-55 bg-gray-50/50'
                        : isSelectedInPlan
                        ? 'bg-primary-50/25'
                        : ''
                    }`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2.5">
                      <div className="min-w-0 flex-1 flex items-center gap-2.5">
                        {isPlannableToggle && (
                          <input
                            type="checkbox"
                            checked={isSelectedInPlan}
                            onChange={handleTogglePlanSelection}
                            aria-label={
                              isSelectedInPlan
                                ? `取消选中 ${course.courseName}`
                                : `选中 ${course.courseName} 加入规划`
                            }
                            className="w-4 h-4 rounded text-primary-600 focus:ring-primary-500 cursor-pointer flex-shrink-0"
                          />
                        )}
                        <div className="flex items-center gap-2 flex-wrap min-w-0">
                          <span className="text-sm font-medium text-gray-900">
                            {course.kind === 'gen-elective'
                              ? `通识选修池（${course.courseName}）`
                              : course.courseName}
                          </span>
                          {course.courseCode && (
                            <span className="text-[11px] font-mono text-gray-400">
                              {course.courseCode}
                            </span>
                          )}
                          <span className="text-xs text-gray-500">
                            {course.kind === 'gen-elective'
                              ? `参考 ${course.credits} 学分`
                              : `${course.credits} 学分`}
                          </span>
                          {course.kind === 'elective' && (
                            <span className="px-1.5 py-0.5 rounded text-[10px] bg-indigo-50 text-indigo-600">
                              选修
                            </span>
                          )}
                          {course.kind === 'gen-elective' && (
                            <span className="px-1.5 py-0.5 rounded text-[10px] bg-teal-50 text-teal-700">
                              多门真实课按总分抵扣
                            </span>
                          )}
                          {isPassFail && (
                            <span
                              className="px-1.5 py-0.5 rounded text-[10px] font-medium bg-teal-50 text-teal-700"
                              title="仅区分通过 / 不通过，计入毕业学分，不计入 CGPA"
                            >
                              通过制 · 不计绩点
                            </span>
                          )}

                          {/* 提前修 / 延修 进度偏差标签 */}
                          {scheduleVariance === 'early' && actualSemester && (
                            <span className="px-1.5 py-0.5 rounded text-[10px] font-medium bg-sky-50 text-sky-700">
                              {status === 'completed'
                                ? `提前修完 · ${formatSemesterLabel(actualSemester)}`
                                : `提前至 ${formatSemesterLabel(actualSemester)}`}
                            </span>
                          )}
                          {scheduleVariance === 'deferred' && status === 'remaining' && (
                            <span className="px-1.5 py-0.5 rounded text-[10px] font-medium bg-amber-50 text-amber-700">
                              延修待补
                            </span>
                          )}
                          {scheduleVariance === 'deferred' &&
                            status !== 'remaining' &&
                            actualSemester && (
                              <span className="px-1.5 py-0.5 rounded text-[10px] font-medium bg-amber-50 text-amber-700">
                                延后至 {formatSemesterLabel(actualSemester)}
                              </span>
                            )}

                          {/* 异代码等效转学分标记 */}
                          {isEquivalencyMatch && matchedGrade && (
                            <span className="px-1.5 py-0.5 rounded text-[10px] font-medium bg-violet-50 text-violet-700">
                              等效抵扣：{matchedGrade.courseCode || matchedGrade.courseName}
                            </span>
                          )}
                        </div>
                      </div>

                      <div className="flex items-center gap-1.5 flex-shrink-0 flex-wrap">
                        {status === 'completed' && (
                          <>
                            <span
                              className={`px-2.5 py-1 rounded-lg text-xs font-semibold ${
                                matchedGrade && !isGradeCountedInCGPA(matchedGrade)
                                  ? 'bg-violet-50 text-violet-700'
                                  : 'bg-emerald-50 text-emerald-700'
                              }`}
                            >
                              {matchedGrade
                                ? gradeBadgeText(matchedGrade)
                                : course.kind === 'gen-elective'
                                ? `已修（总池已抵 ${genCompletedCredits ?? course.credits} 分）`
                                : '已修'}
                            </span>

                            {/* 若该已完成课（含转学分课）正在规划重修，单按钮切换选中 / 取消选中 */}
                            {matchedFutureCourse ? (
                              <button
                                type="button"
                                onClick={() => {
                                  onSetFutureCourseExcluded(matchedFutureCourse.id, true);
                                  setFeedback(`已取消选中「${course.courseName}」的重修规划`);
                                }}
                                className="group px-2.5 py-1 rounded-lg text-xs font-medium bg-purple-600 text-white hover:bg-gray-200 hover:text-gray-700 transition-colors"
                                title="点击取消选中重修规划"
                              >
                                <span className="group-hover:hidden">✓ 已选重修</span>
                                <span className="hidden group-hover:inline">取消选中</span>
                              </button>
                            ) : (
                              canOfferRetake &&
                              matchedGrade && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    handleAddRetakeFromPlan(
                                      course,
                                      matchedGrade,
                                      activeSemester.semester.semesterCode
                                    )
                                  }
                                  className="px-2.5 py-1 rounded-lg text-xs font-medium text-purple-700 bg-purple-50 hover:bg-purple-100 border border-purple-200/70 transition-colors"
                                  title={
                                    !isGradeCountedInCGPA(matchedGrade)
                                      ? '放弃仅转学分，改为重修拿正式绩点（将计入 CGPA）'
                                      : '加入未来规划重修以覆盖原绩点'
                                  }
                                >
                                  {!isGradeCountedInCGPA(matchedGrade) ? '转学分重修' : '重修规划'}
                                </button>
                              )
                            )}

                            {isEquivalencyMatch && (
                              <button
                                type="button"
                                onClick={() => {
                                  onSetEquivalency(course.id, null);
                                  setFeedback(`已解除「${course.courseName}」的转学分等效绑定`);
                                }}
                                className="px-2 py-1 rounded-lg text-[11px] text-gray-400 hover:text-red-600 hover:bg-red-50 transition-colors"
                                title="解除等效抵扣关联"
                              >
                                解绑
                              </button>
                            )}
                          </>
                        )}

                        {status === 'in_progress' && (
                          <>
                            {matchedFutureCourse ? (
                              <button
                                type="button"
                                onClick={handleTogglePlanSelection}
                                className="group px-3 py-1 rounded-lg text-xs font-semibold bg-primary-600 text-white hover:bg-gray-200 hover:text-gray-700 transition-colors"
                                title="点击取消选中（不再参与未来规划与模拟）"
                              >
                                <span className="group-hover:hidden">
                                  ✓ {matchedFutureCourse.source === 'ac-current' ? '教务在修' : '已选中'}
                                </span>
                                <span className="hidden group-hover:inline">取消选中</span>
                              </button>
                            ) : course.kind === 'gen-elective' &&
                              matchedGenFutureCourses &&
                              matchedGenFutureCourses.length > 0 ? (
                              <button
                                type="button"
                                onClick={() => {
                                  onSetFutureCoursesExcluded(
                                    matchedGenFutureCourses.map((c) => c.id),
                                    true
                                  );
                                  setFeedback(`已取消选中本学期 ${matchedGenFutureCourses.length} 门通识规划`);
                                }}
                                className="group px-3 py-1 rounded-lg text-xs font-semibold bg-primary-600 text-white hover:bg-gray-200 hover:text-gray-700 transition-colors"
                                title="点击取消选中本学期通识规划"
                              >
                                <span className="group-hover:hidden">
                                  ✓ 已选中（抵 {genInProgressCredits ?? course.credits} 分）
                                </span>
                                <span className="hidden group-hover:inline">取消选中</span>
                              </button>
                            ) : (
                              <span className="px-2.5 py-1 rounded-lg text-xs font-semibold bg-primary-50 text-primary-700">
                                在修/规划中（抵 {genInProgressCredits ?? course.credits} 分）
                              </span>
                            )}
                          </>
                        )}

                        {status === 'elective_satisfied' && (
                          <span className="px-2.5 py-1 rounded-lg text-xs font-medium bg-gray-100 text-gray-500">
                            选修已满
                          </span>
                        )}

                        {status === 'remaining' && course.kind !== 'gen-elective' && (
                          <>
                            {evaluated.unclaimedGrades.length > 0 && (
                              <button
                                type="button"
                                onClick={() =>
                                  setLinkingCourseId(isLinkingThis ? null : course.id)
                                }
                                className="px-2.5 py-1 rounded-lg text-xs font-medium text-violet-700 bg-violet-50 hover:bg-violet-100 border border-violet-200/70 transition-colors"
                                title="转专业同学可绑定原专业已修的异代码课程抵扣此学分"
                              >
                                {isLinkingThis ? '取消关联' : '关联转学分'}
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={handleTogglePlanSelection}
                              className="px-3 py-1 rounded-lg text-xs font-medium text-primary-700 bg-primary-50 hover:bg-primary-100 transition-colors"
                            >
                              + 选中规划
                            </button>
                          </>
                        )}

                        {status === 'remaining' && course.kind === 'gen-elective' && (
                          <span className="text-xs font-semibold text-amber-600">
                            本槽还差 {remainingGenCredits ?? course.credits} 学分
                          </span>
                        )}
                      </div>
                    </div>

                    {/* 转专业异代码课程等效绑定面板 */}
                    {isLinkingThis && (
                      <div className="p-3 rounded-xl bg-violet-50/70 border border-violet-200 space-y-2">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <p className="text-xs font-medium text-violet-900">
                            选择成绩表中用于抵扣「{course.courseName}」的原专业课程：
                          </p>
                          <label className="flex items-center gap-1.5 text-[11px] text-violet-800 cursor-pointer">
                            <input
                              type="checkbox"
                              checked={linkMarkAsCT}
                              onChange={(e) => setLinkMarkAsCT(e.target.checked)}
                              className="rounded text-violet-600"
                            />
                            <span>同时标记为「转学分 CT（不计入新专业 CGPA）」</span>
                          </label>
                        </div>
                        <div className="flex flex-wrap gap-1.5">
                          {evaluated.unclaimedGrades.map((ug) => (
                            <button
                              key={ug.id}
                              type="button"
                              onClick={() => {
                                onSetEquivalency(course.id, ug.id);
                                if (linkMarkAsCT) {
                                  onUpdateGradeStatus(ug.id, 'credit_transfer');
                                }
                                setLinkingCourseId(null);
                                setFeedback(
                                  `已用「${ug.courseName}」抵扣「${course.courseName}」${
                                    linkMarkAsCT ? '（已标记为转学分不计绩点）' : '（保留原绩点计入 CGPA）'
                                  }`
                                );
                              }}
                              className="px-2.5 py-1 rounded-lg text-xs bg-white hover:bg-violet-100 text-gray-800 border border-violet-200 transition-colors"
                            >
                              {ug.courseCode ? `${ug.courseCode} · ` : ''}
                              {ug.courseName}（{ug.credits}分 ·{' '}
                              {isGradeCountedInCGPA(ug)
                                ? ug.gradePoint.toFixed(1)
                                : ug.rawGradeText || 'CT'}
                              ）
                            </button>
                          ))}
                        </div>
                      </div>
                    )}

                    {/* 展示本小学期实际修读 / 在修的真实课程（如 5分 / 6分 / 7分 多门课） */}
                    {course.kind === 'gen-elective' &&
                      ((matchedGenGrades && matchedGenGrades.length > 0) ||
                        (matchedGenFutureCourses && matchedGenFutureCourses.length > 0)) && (
                        <div className="pl-3 border-l-2 border-teal-200 space-y-1 text-xs">
                          {matchedGenGrades && matchedGenGrades.length > 0 && (
                            <p className="text-gray-600">
                              本学期实修 {matchedGenGrades.length} 门（共{' '}
                              <span className="font-semibold text-emerald-700">
                                {semGenActualCredits} 学分
                              </span>
                              ）：
                              {matchedGenGrades
                                .map(
                                  (g) =>
                                    `${g.courseName}（${g.credits}分·${
                                      isGradeCountedInCGPA(g)
                                        ? g.gradePoint.toFixed(1)
                                        : g.rawGradeText || 'P'
                                    }）`
                                )
                                .join('、')}
                              {semGenActualCredits < course.credits &&
                                status === 'completed' && (
                                  <span className="ml-1 text-teal-700">
                                    · 差额已由其他学期多修学分在总池中自动补齐
                                  </span>
                                )}
                            </p>
                          )}
                          {matchedGenFutureCourses && matchedGenFutureCourses.length > 0 && (
                            <p className="text-gray-600">
                              本学期在修/已规划 {matchedGenFutureCourses.length} 门（共{' '}
                              <span className="font-semibold text-primary-700">
                                {semGenFutureCredits} 学分
                              </span>
                              ）：
                              {matchedGenFutureCourses
                                .map((fc) => `${fc.courseName}（${fc.credits}分）`)
                                .join('、')}
                            </p>
                          )}
                        </div>
                      )}

                    {/* 待修通识槽：提供按二月小学期真实选课组合（5/6/7分）拆分加入规划 */}
                    {course.kind === 'gen-elective' && status === 'remaining' && (
                      <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                        <span className="text-[11px] text-gray-500 mr-1">
                          按多门课拆分加入未来模拟：
                        </span>
                        {[
                          { label: '3+3（6分）', splits: [3, 3] },
                          { label: '2+2+2（6分）', splits: [2, 2, 2] },
                          { label: '3+2（5分）', splits: [3, 2] },
                          { label: '3+2+2（7分）', splits: [3, 2, 2] },
                        ].map((preset) => (
                          <button
                            key={preset.label}
                            type="button"
                            onClick={() =>
                              handleAddGenSplit(
                                activeSemester.semester.semesterCode,
                                preset.splits
                              )
                            }
                            className="px-2 py-1 rounded-md text-[11px] font-medium text-teal-800 bg-teal-50 hover:bg-teal-100 border border-teal-200/70 transition-colors"
                          >
                            + {preset.label}
                          </button>
                        ))}
                        <button
                          type="button"
                          onClick={() =>
                            handleAddGenSplit(activeSemester.semester.semesterCode, [
                              remainingGenCredits ?? course.credits,
                            ])
                          }
                          className="px-2 py-1 rounded-md text-[11px] font-medium text-gray-600 bg-gray-100 hover:bg-gray-200 transition-colors"
                        >
                          + 整块（{remainingGenCredits ?? course.credits}分）
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
