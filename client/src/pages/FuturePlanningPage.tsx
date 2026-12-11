import { useState, useEffect, useMemo } from 'react';
import { Link } from 'react-router-dom';
import { v4 as uuidv4 } from 'uuid';
import { useGradeStore } from '../store/useGradeStore';
import { CGPADisplay } from '../components/grade/CGPADisplay';
import { ReconciliationBanner } from '../components/future/ReconciliationBanner';
import { StudyPlanPanel } from '../features/study-plan/StudyPlanPanel';
import { StudyPlanImportModal } from '../features/study-plan/StudyPlanImportModal';
import type {
  CoursePlanSuggestion,
  PlanningScenario,
  FutureCourse,
  GradeStatus,
  LetterGrade,
  Grade,
  StudyPlan,
} from '../types/grade';
import {
  GRADE_POINT_MAP,
  ALL_GRADE_POINTS,
  gradePointToLetterGrade,
  formatSemesterLabel,
  isGradeCountedInCGPA,
  isPassFailCourse,
  normalizeCourseCode,
  normalizeSemesterCode,
  compareSemesters,
} from '../types/grade';
import { calculateCGPA } from '../utils/cgpaCalculator';
import {
  buildBestGradeByCode,
  evaluateStudyPlan,
  getLatestGradedSemester,
  reconcileFutureCourses,
  suggestTargetSemesterForDeferred,
} from '../utils/courseReconciliation';

const TARGET_PRESETS = [
  { label: '3.0 二等上', value: 3.0 },
  { label: '3.5 奖学金', value: 3.5 },
  { label: '3.7 一等荣誉', value: 3.7 },
];

interface ScrapedGradeItem {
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

interface ScrapedCurrentCourse {
  courseCode: string;
  courseName: string;
  credits: number;
}

export function FuturePlanningPage() {
  const {
    grades,
    targetCGPA,
    setTargetCGPA,
    futureCourses,
    addFutureCourse,
    addFutureCourses,
    updateFutureCourse,
    setFutureCoursesExcluded,
    removeFutureCourse,
    removeFutureCourses,
    restoreFutureCourses,
    clearFutureCourses,
    studyPlan,
    mergeStudyPlan,
    setStudyPlanEquivalency,
    clearStudyPlan,
    updateGrade,
    acSync,
    hasSyncedInSession,
    setHasSyncedInSession,
    applyAcSync,
    dismissedReconcileIds,
    dismissReconcileIds,
  } = useGradeStore();

  // ─── 手动添加课程表单状态 ───
  const [newCourse, setNewCourse] = useState({
    courseName: '',
    courseCode: '',
    credits: 3,
    difficulty: 'medium' as 'easy' | 'medium' | 'hard',
    semester: '',
  });
  const [showAutocomplete, setShowAutocomplete] = useState(false);

  // ─── Study Plan 导入弹窗 ───
  const [isStudyPlanModalOpen, setIsStudyPlanModalOpen] = useState(false);

  // ─── 清理撤销 Toast ───
  const [lastCleanedCourses, setLastCleanedCourses] = useState<FutureCourse[]>([]);

  // ─── 学期作用域筛选（支持多学期 / 本学期自由切换模拟与规划） ───
  const [selectedScope, setSelectedScope] = useState<string>('all');

  // ─── 教务系统同步状态 ───
  const [showImport, setShowImport] = useState(false);
  const [importUsername, setImportUsername] = useState('');
  const [importPassword, setImportPassword] = useState('');
  const [syncGradesToo, setSyncGradesToo] = useState(true);
  const [importLoading, setImportLoading] = useState(false);
  const [importError, setImportError] = useState<string | null>(null);
  const [importMessage, setImportMessage] = useState<string | null>(null);
  const [importWarnings, setImportWarnings] = useState<string[]>([]);

  // ─── 自动对账引擎（打开页面 / 成绩更新 / 学期推进时自动运行） ───
  const reconcileItems = useMemo(
    () =>
      reconcileFutureCourses({
        futureCourses,
        grades,
        acSync,
        studyPlan,
        dismissedIds: dismissedReconcileIds,
      }),
    [futureCourses, grades, acSync, studyPlan, dismissedReconcileIds]
  );

  // ─── 毕业 CGPA 理论上限与区间预测（基于 Study Plan 剩余计绩点学分，自动排除 Industrial Training 等通过制学分） ───
  const graduationProjection = useMemo(() => {
    if (!studyPlan || grades.length === 0) return null;
    const evaluated = evaluateStudyPlan({ studyPlan, grades, futureCourses, acSync });
    const remainingGpaCredits = evaluated.inProgressGpaCredits + evaluated.remainingGpaCredits;
    const remainingPassFailCredits = evaluated.remainingPassFailCredits;
    if (remainingGpaCredits <= 0) return null;

    const current = calculateCGPA(grades);
    if (current.totalCredits <= 0) return null;

    const denom = current.totalCredits + remainingGpaCredits;
    const maxCGPA = (current.totalGradePoints + remainingGpaCredits * 4.0) / denom;
    const solid37CGPA = (current.totalGradePoints + remainingGpaCredits * 3.7) / denom;
    const solid33CGPA = (current.totalGradePoints + remainingGpaCredits * 3.3) / denom;

    return {
      remainingGpaCredits: Math.round(remainingGpaCredits * 10) / 10,
      remainingPassFailCredits: Math.round(remainingPassFailCredits * 10) / 10,
      maxCGPA: Math.round(maxCGPA * 100) / 100,
      solid37CGPA: Math.round(solid37CGPA * 100) / 100,
      solid33CGPA: Math.round(solid33CGPA * 100) / 100,
    };
  }, [studyPlan, grades, futureCourses, acSync]);

  // ─── Study Plan 可选学期下拉列表（用于课程行内调整目标学期） ───
  const selectableSemesters = useMemo(() => {
    const set = new Set<string>();
    if (acSync.currentSemester) set.add(normalizeSemesterCode(acSync.currentSemester));
    if (studyPlan) {
      for (const s of studyPlan.semesters) {
        const sc = normalizeSemesterCode(s.semesterCode);
        if (sc) set.add(sc);
      }
    }
    for (const fc of futureCourses) {
      const sc = normalizeSemesterCode(fc.semester);
      if (sc) set.add(sc);
    }
    return Array.from(set)
      .filter(Boolean)
      .sort((a, b) => compareSemesters(a, b));
  }, [acSync.currentSemester, studyPlan, futureCourses]);

  // ─── Study Plan 自动补全候选列表（仅显示待修课程） ───
  const autocompleteCandidates = useMemo(() => {
    const q = newCourse.courseName.trim().toLowerCase();
    if (!studyPlan || q.length < 1) return [];
    const evaluated = evaluateStudyPlan({ studyPlan, grades, futureCourses, acSync });
    const results: {
      courseName: string;
      courseCode: string;
      credits: number;
      semesterCode: string;
      semesterLabel: string;
    }[] = [];

    for (const sem of evaluated.semesters) {
      for (const ec of sem.courses) {
        if (ec.course.kind === 'gen-elective') continue;
        if (ec.status === 'completed' || ec.status === 'elective_satisfied') continue;
        const nameLow = ec.course.courseName.toLowerCase();
        const codeLow = ec.course.courseCode.toLowerCase();
        const initials = ec.course.courseName
          .split(/[\s\-/]+/)
          .filter(Boolean)
          .map((w) => w[0]?.toLowerCase() || '')
          .join('');
        if (
          nameLow.includes(q) ||
          codeLow.includes(q) ||
          normalizeCourseCode(codeLow).toLowerCase().includes(q) ||
          (q.length >= 2 && initials.includes(q))
        ) {
          results.push({
            courseName: ec.course.courseName,
            courseCode: ec.course.courseCode,
            credits: ec.course.credits,
            semesterCode: sem.semester.semesterCode,
            semesterLabel: sem.semester.semesterCode
              ? formatSemesterLabel(sem.semester.semesterCode)
              : sem.semester.label,
          });
        }
      }
    }
    return results.slice(0, 6);
  }, [newCourse.courseName, studyPlan, grades, futureCourses, acSync]);

  // ─── 学期分桶计算 ───
  const semesterBuckets = useMemo(() => {
    const map = new Map<
      string,
      {
        key: string;
        label: string;
        courses: FutureCourse[];
        credits: number;
        enabledCount: number;
        enabledCredits: number;
      }
    >();
    for (const c of futureCourses) {
      const norm = normalizeSemesterCode(c.semester);
      const key = norm || '__unassigned__';
      const label = norm ? formatSemesterLabel(norm) : '未指定学期';
      const isEnabled = !c.excluded;
      const existing = map.get(key);
      if (!existing) {
        map.set(key, {
          key,
          label,
          courses: [c],
          credits: c.credits,
          enabledCount: isEnabled ? 1 : 0,
          enabledCredits: isEnabled ? c.credits : 0,
        });
      } else {
        existing.courses.push(c);
        existing.credits += c.credits;
        if (isEnabled) {
          existing.enabledCount += 1;
          existing.enabledCredits += c.credits;
        }
      }
    }
    return Array.from(map.values()).sort((a, b) => {
      if (a.key === '__unassigned__') return 1;
      if (b.key === '__unassigned__') return -1;
      return compareSemesters(a.key, b.key);
    });
  }, [futureCourses]);

  // 如果当前选中的 scope 已不存在（比如刚清空了该学期），自动回退到 'all'
  useEffect(() => {
    if (selectedScope !== 'all' && !semesterBuckets.some((b) => b.key === selectedScope)) {
      setSelectedScope('all');
    }
  }, [selectedScope, semesterBuckets]);

  // 当前作用域下的全部课程（含已取消选中项，保留在列表里方便随时重新勾选）
  const scopedCourses = useMemo(() => {
    if (selectedScope === 'all') return futureCourses;
    const bucket = semesterBuckets.find((b) => b.key === selectedScope);
    return bucket ? bucket.courses : futureCourses;
  }, [futureCourses, semesterBuckets, selectedScope]);

  // 当前作用域下已勾选参与模拟与规划计算的课程
  const activeCourses = useMemo(
    () => scopedCourses.filter((c) => !c.excluded),
    [scopedCourses]
  );

  // 区分「计绩点课程」与「通过制 Pass/Fail 课程（如 Industrial Training and Practicum）」
  const gpaActiveCourses = useMemo(
    () => activeCourses.filter((c) => !isPassFailCourse(c)),
    [activeCourses]
  );
  const passFailActiveCourses = useMemo(
    () => activeCourses.filter((c) => isPassFailCourse(c)),
    [activeCourses]
  );

  const totalEnabledCount = useMemo(
    () => futureCourses.filter((c) => !c.excluded).length,
    [futureCourses]
  );
  const totalEnabledCredits = useMemo(
    () =>
      Math.round(
        futureCourses.filter((c) => !c.excluded).reduce((s, c) => s + c.credits, 0) * 10
      ) / 10,
    [futureCourses]
  );
  const activeGpaCredits = useMemo(
    () => Math.round(gpaActiveCourses.reduce((s, c) => s + c.credits, 0) * 10) / 10,
    [gpaActiveCourses]
  );
  const activePassFailCredits = useMemo(
    () => Math.round(passFailActiveCourses.reduce((s, c) => s + c.credits, 0) * 10) / 10,
    [passFailActiveCourses]
  );

  const activeScopeLabel = useMemo(() => {
    if (selectedScope === 'all') {
      return semesterBuckets.length > 1 ? '全部选定规划' : '本学期';
    }
    const bucket = semesterBuckets.find((b) => b.key === selectedScope);
    return bucket ? bucket.label : '本学期';
  }, [selectedScope, semesterBuckets]);

  const handleImportCurrentSemester = async () => {
    if (!importUsername.trim() || !importPassword.trim()) {
      setImportError('请输入学号和密码');
      return;
    }
    setImportLoading(true);
    setImportError(null);
    setImportMessage(null);
    setImportWarnings([]);

    try {
      const res = await fetch(
        `${import.meta.env.VITE_API_BASE_URL || ''}/api/v1/scrape/sync`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            username: importUsername.trim(),
            password: importPassword.trim(),
            semesterId: 'all',
            includeGrades: syncGradesToo || grades.length === 0,
            includeCurrentSemester: true,
          }),
        }
      );

      const data = await res.json();
      if (!res.ok || !data.success) {
        setImportError(data.error || '同步失败');
        return;
      }

      const payload = data.data;
      const scrapedGrades: Grade[] = ((payload.grades || []) as ScrapedGradeItem[]).map((g) => {
        const counted = isGradeCountedInCGPA(g);
        return {
          id: uuidv4(),
          courseName: g.courseName,
          courseCode: g.courseCode,
          credits: g.credits,
          letterGrade: g.letterGrade,
          gradePoint: counted ? GRADE_POINT_MAP[g.letterGrade] : 0,
          semester: g.semester,
          isRetake: g.isRetake,
          gradeStatus: g.gradeStatus || 'graded',
          rawGradeText: g.rawGradeText,
        };
      });
      const scrapedCurrent: ScrapedCurrentCourse[] = payload.currentSemesterCourses || [];
      setImportWarnings(payload.warnings || []);

      const summary = applyAcSync({
        grades: scrapedGrades.length > 0 ? scrapedGrades : undefined,
        replaceAllGrades: scrapedGrades.length > 0,
        currentSemesterCourses: scrapedCurrent,
        syncCurrentSemester: scrapedCurrent.length > 0,
        currentSemester: payload.currentSemester,
        currentSemesterLabel: payload.currentSemesterLabel,
        availableSemesters: payload.semesters,
        syncedFrom: 'future-planning',
      });

      const parts: string[] = [];
      if (summary.gradesCount > 0) parts.push(`同步 ${summary.gradesCount} 门历史成绩`);
      if (summary.currentAddedCount > 0) {
        parts.push(`更新 ${summary.currentAddedCount} 门本学期课程`);
      }
      if (summary.retakeCount > 0) parts.push(`识别 ${summary.retakeCount} 门重修`);
      if (summary.replacedOldCurrentCount > 0) {
        parts.push(`自动替换 ${summary.replacedOldCurrentCount} 门旧学期教务课`);
      }
      setImportMessage(parts.join('，') || '同步完成');

      // 清空密码并收起登录区
      setImportPassword('');
      setShowImport(false);
    } catch {
      setImportError('无法连接到后端服务，请确保服务已启动');
    } finally {
      setImportLoading(false);
    }
  };

  const [planResult, setPlanResult] = useState<{
    isAchievable: boolean;
    requiredAverageGPA: number;
    suggestions: CoursePlanSuggestion[];
    scenarios: PlanningScenario[];
  } | null>(null);

  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [expandedScenario, setExpandedScenario] = useState<'maintain' | 'target' | null>(null);

  // ─── 实时成绩模拟器 ───
  const [simGrades, setSimGrades] = useState<Record<string, LetterGrade>>({});
  // 通过制课程（如 Industrial Training）的模拟结果：仅通过 (P) 或不通过 (NP)，不计入 CGPA
  const [simPassFail, setSimPassFail] = useState<Record<string, 'P' | 'NP'>>({});

  useEffect(() => {
    setSimGrades((prev) => {
      const next: Record<string, LetterGrade> = {};
      for (const c of futureCourses) {
        next[c.id] = prev[c.id] || 'A';
      }
      return next;
    });
    setSimPassFail((prev) => {
      const next: Record<string, 'P' | 'NP'> = {};
      for (const c of futureCourses) {
        if (isPassFailCourse(c)) {
          next[c.id] = prev[c.id] || 'P';
        }
      }
      return next;
    });
  }, [futureCourses]);

  const simulationResult = useMemo(() => {
    const currentCGPA = grades.length > 0 ? calculateCGPA(grades).cgpa : 0;
    if (gpaActiveCourses.length === 0) {
      return { simulatedCGPA: currentCGPA, currentCGPA, delta: 0 };
    }

    const simulatedFutureGrades: Grade[] = gpaActiveCourses.map((fc) => {
      const letter = simGrades[fc.id] || 'A';
      return {
        id: 'sim-' + fc.id,
        courseName: fc.courseName,
        courseCode: fc.courseCode,
        credits: fc.credits,
        letterGrade: letter,
        gradePoint: GRADE_POINT_MAP[letter],
        gradeStatus: 'graded',
      };
    });

    const result = calculateCGPA([...grades, ...simulatedFutureGrades]);
    return {
      simulatedCGPA: result.cgpa,
      currentCGPA,
      delta: result.cgpa - currentCGPA,
    };
  }, [grades, gpaActiveCourses, simGrades]);

  const handleSimGradeChange = (courseId: string, newGP: number) => {
    setSimGrades((prev) => ({
      ...prev,
      [courseId]: gradePointToLetterGrade(newGP),
    }));
  };

  const handleSimReset = (toGrade: LetterGrade) => {
    setSimGrades((prev) => {
      const next = { ...prev };
      for (const c of gpaActiveCourses) next[c.id] = toGrade;
      return next;
    });
  };

  const getGradeStyle = (gp: number) => {
    if (gp >= 3.7) return 'bg-emerald-50 text-emerald-700';
    if (gp >= 3.0) return 'bg-blue-50 text-blue-700';
    if (gp >= 2.0) return 'bg-amber-50 text-amber-700';
    return 'bg-red-50 text-red-700';
  };

  useEffect(() => {
    if (grades.length > 0 && gpaActiveCourses.length > 0) {
      fetchPlanSuggestions();
    } else {
      setPlanResult(null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [grades, targetCGPA, gpaActiveCourses]);

  const fetchPlanSuggestions = async () => {
    setIsLoading(true);
    setError(null);
    try {
      const response = await fetch(
        `${import.meta.env.VITE_API_BASE_URL || ''}/api/v1/planning/future`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            currentGrades: grades,
            targetCGPA,
            futureCourses: gpaActiveCourses,
          }),
        }
      );

      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const result = await response.json();
      if (result.success) {
        setPlanResult({
          isAchievable: result.data.isAchievable,
          requiredAverageGPA: result.data.requiredAverageGPA,
          suggestions: result.data.suggestedDistribution,
          scenarios: result.data.scenarios,
        });
      }
    } catch {
      setError('获取规划建议失败，请稍后重试');
    } finally {
      setIsLoading(false);
    }
  };

  const handleAddCourse = (e: React.FormEvent) => {
    e.preventDefault();
    if (!newCourse.courseName.trim()) return;

    const cleanCode = newCourse.courseCode.trim();
    const normCode = normalizeCourseCode(cleanCode);
    const bestByCode = buildBestGradeByCode(grades);
    const orig = normCode ? bestByCode.get(normCode) : undefined;
    const normSem = normalizeSemesterCode(newCourse.semester);

    const autoPassFail = isPassFailCourse({
      courseName: newCourse.courseName.trim(),
      courseCode: cleanCode,
    });

    addFutureCourse({
      id: uuidv4(),
      courseName: newCourse.courseName.trim(),
      courseCode: cleanCode || undefined,
      credits: newCourse.credits || 3,
      estimatedDifficulty: newCourse.difficulty,
      semester: normSem || undefined,
      source: 'manual',
      ...(autoPassFail ? { isPassFail: true } : {}),
      ...(orig && !autoPassFail
        ? {
            isRetake: true,
            originalGradeId: orig.id,
            isTransferRetake: !isGradeCountedInCGPA(orig),
            originalGradeSnapshot: {
              gradePoint: orig.gradePoint,
              letterGrade: orig.letterGrade,
              semester: normalizeSemesterCode(orig.semester) || undefined,
            },
          }
        : {}),
    });

    setNewCourse({
      courseName: '',
      courseCode: '',
      credits: 3,
      difficulty: 'medium',
      semester: newCourse.semester,
    });
    setShowAutocomplete(false);
  };

  const handleStudyPlanConfirm = ({
    plan,
    mode,
    alsoAddToFuture,
  }: {
    plan: StudyPlan;
    mode: 'replace' | 'merge';
    alsoAddToFuture: boolean;
  }) => {
    mergeStudyPlan(plan, mode);

    if (alsoAddToFuture) {
      const evaluated = evaluateStudyPlan({
        studyPlan: plan,
        grades,
        futureCourses,
        acSync,
      });
      const baseline = getLatestGradedSemester(grades);
      const toAdd: FutureCourse[] = [];
      for (const evalSem of evaluated.semesters) {
        for (const ec of evalSem.courses) {
          if (ec.course.kind === 'required' && ec.status === 'remaining') {
            const { targetSemester, isDeferred } = suggestTargetSemesterForDeferred({
              planSemesterCode: evalSem.semester.semesterCode,
              studyPlan: plan,
              grades,
              acSync,
            });
            toAdd.push({
              id: uuidv4(),
              courseName: ec.course.courseName,
              courseCode: ec.course.courseCode || undefined,
              credits: ec.course.credits,
              estimatedDifficulty: 'medium',
              source: 'study-plan',
              semester: targetSemester || undefined,
              plannedSemester:
                isDeferred && evalSem.semester.semesterCode
                  ? normalizeSemesterCode(evalSem.semester.semesterCode) || undefined
                  : undefined,
              baselineSemester: baseline || undefined,
              isPassFail: isPassFailCourse(ec.course) ? true : undefined,
              addedAt: Date.now(),
            });
          }
        }
      }
      if (toAdd.length > 0) {
        addFutureCourses(toAdd);
      }
    }
  };

  const handleCleanReconciledCourses = (coursesToRemove: FutureCourse[]) => {
    setLastCleanedCourses(coursesToRemove);
    removeFutureCourses(coursesToRemove.map((c) => c.id));
  };

  const handleMarkAsRetake = (courseId: string, matchedGrade: Grade) => {
    updateFutureCourse(courseId, {
      isRetake: true,
      isTransferRetake: !isGradeCountedInCGPA(matchedGrade),
      originalGradeId: matchedGrade.id,
      courseCode: matchedGrade.courseCode || undefined,
      originalGradeSnapshot: {
        gradePoint: matchedGrade.gradePoint,
        letterGrade: matchedGrade.letterGrade,
        semester: normalizeSemesterCode(matchedGrade.semester) || undefined,
      },
    });
  };

  const handleUpdateGradeStatus = (gradeId: string, status: GradeStatus) => {
    const rawMap: Partial<Record<GradeStatus, string>> = {
      credit_transfer: 'CT',
      pass_fail: 'P',
      exempt: 'EX',
      excluded_transfer: '未转入',
    };
    updateGrade(gradeId, {
      gradeStatus: status,
      rawGradeText: status === 'graded' ? undefined : rawMap[status],
    });
  };

  const getFlexibilityColor = (flex: string) => {
    switch (flex) {
      case 'flexible':
        return 'bg-green-100 text-green-800';
      case 'moderate':
        return 'bg-yellow-100 text-yellow-800';
      case 'strict':
        return 'bg-red-100 text-red-800';
      default:
        return 'bg-gray-100 text-gray-800';
    }
  };

  const getFlexibilityText = (flex: string) => {
    switch (flex) {
      case 'flexible':
        return '灵活';
      case 'moderate':
        return '中等';
      case 'strict':
        return '严格';
      default:
        return flex;
    }
  };

  const getSourceBadge = (source?: FutureCourse['source']) => {
    switch (source) {
      case 'ac-current':
        return { text: '教务课表', cls: 'bg-sky-50 text-sky-700' };
      case 'study-plan':
        return { text: 'Study Plan', cls: 'bg-indigo-50 text-indigo-700' };
      default:
        return null;
    }
  };

  // ─── 教务同步卡片（仅在本次会话未登录抓取时展示；任一页面已同步则自动隐藏） ───
  const renderAcSyncCard = (defaultExpanded = false) => {
    if (hasSyncedInSession) return null;
    const isExpanded = showImport || defaultExpanded;

    return (
      <div className="bg-white rounded-2xl shadow-sm border border-gray-200 p-6">
        <div className="flex justify-between items-center gap-4">
          <div>
            <h3 className="text-base font-semibold text-gray-900">
              从教务系统同步本学期课程
            </h3>
            <p className="text-xs text-gray-500 mt-1">
              一次登录 <span className="font-mono text-primary-600">ac.xmu.edu.my</span> 自动同步本学期已选课（可选同时刷新全部成绩），并自动替换上学期教务旧课
            </p>
          </div>
          {!defaultExpanded && (
            <button
              type="button"
              onClick={() => {
                setShowImport((v) => !v);
                setImportError(null);
              }}
              className="px-4 py-2 text-xs font-medium text-primary-700 bg-primary-50 hover:bg-primary-100 rounded-xl transition-colors flex-shrink-0"
            >
              {isExpanded ? '收起' : '展开登录'}
            </button>
          )}
        </div>

        {isExpanded && (
          <div className="mt-4 pt-4 border-t border-gray-100 space-y-3">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-gray-500 mb-1">学号</label>
                <input
                  type="text"
                  value={importUsername}
                  onChange={(e) => {
                    setImportUsername(e.target.value);
                    setImportError(null);
                  }}
                  placeholder="输入学号"
                  className="w-full px-3 py-2 border border-gray-200 rounded-xl text-sm focus:ring-2 focus:ring-primary-500/20 focus:border-primary-400 transition-colors"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-gray-500 mb-1">密码</label>
                <input
                  type="password"
                  value={importPassword}
                  onChange={(e) => {
                    setImportPassword(e.target.value);
                    setImportError(null);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !importLoading) handleImportCurrentSemester();
                  }}
                  placeholder="输入密码"
                  className="w-full px-3 py-2 border border-gray-200 rounded-xl text-sm focus:ring-2 focus:ring-primary-500/20 focus:border-primary-400 transition-colors"
                />
              </div>
            </div>

            {grades.length > 0 && (
              <label className="flex items-center gap-2 text-xs text-gray-600 cursor-pointer">
                <input
                  type="checkbox"
                  checked={syncGradesToo}
                  onChange={(e) => setSyncGradesToo(e.target.checked)}
                  className="w-4 h-4 rounded text-primary-600 focus:ring-primary-500"
                />
                <span>同时同步最新历史成绩（同步后「成绩录入」页无需再次登录）</span>
              </label>
            )}

            <p className="text-[11px] text-gray-400">
              凭据仅用于本次请求，不会被存储。同步后自动按课程代码识别重修并核对过期未来课程。
            </p>

            {importError && (
              <div className="px-3 py-2 bg-red-50 border border-red-200 rounded-xl">
                <p className="text-xs text-red-600">{importError}</p>
              </div>
            )}

            <button
              type="button"
              onClick={handleImportCurrentSemester}
              disabled={importLoading}
              className="w-full md:w-auto px-5 py-2.5 bg-gradient-to-r from-primary-600 to-primary-700 text-white rounded-xl font-medium text-sm hover:from-primary-700 hover:to-primary-800 disabled:opacity-50 disabled:cursor-not-allowed shadow-sm transition-all"
            >
              {importLoading ? (
                <span className="flex items-center justify-center gap-2">
                  <svg className="animate-spin h-4 w-4" fill="none" viewBox="0 0 24 24">
                    <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                    <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
                  </svg>
                  同步中...
                </span>
              ) : grades.length === 0 || syncGradesToo ? (
                '登录并联合同步成绩与本学期课程'
              ) : (
                '登录并同步本学期课程'
              )}
            </button>
          </div>
        )}
      </div>
    );
  };

  // ─── 无成绩时的友好引导页（不再直接死胡同，支持直接同步教务或先导 Study Plan） ───
  if (grades.length === 0) {
    return (
      <div className="space-y-6">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h1 className="text-2xl font-bold text-gray-900 tracking-tight">未来课程规划</h1>
            <p className="text-sm text-gray-500 mt-1">
              先同步教务成绩或导入你的 Study Plan，即可开始模拟和预测 CGPA
            </p>
          </div>
          <Link
            to="/"
            className="px-4 py-2 text-sm font-medium text-primary-700 bg-primary-50 hover:bg-primary-100 rounded-xl transition-colors"
          >
            前往成绩录入 →
          </Link>
        </div>

        {renderAcSyncCard(true)}

        <StudyPlanPanel
          studyPlan={studyPlan}
          grades={grades}
          futureCourses={futureCourses}
          acSync={acSync}
          onOpenImport={() => setIsStudyPlanModalOpen(true)}
          onClearPlan={clearStudyPlan}
          onAddCoursesToFuture={addFutureCourses}
          onSetFutureCourseExcluded={(id, excluded) => updateFutureCourse(id, { excluded })}
          onSetFutureCoursesExcluded={setFutureCoursesExcluded}
          onSetEquivalency={setStudyPlanEquivalency}
          onUpdateGradeStatus={handleUpdateGradeStatus}
        />

        <StudyPlanImportModal
          isOpen={isStudyPlanModalOpen}
          hasExistingPlan={Boolean(studyPlan)}
          onClose={() => setIsStudyPlanModalOpen(false)}
          onConfirm={handleStudyPlanConfirm}
        />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* 页面标题 + 教务已同步轻状态徽章 */}
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-gray-900 tracking-tight">未来课程规划</h1>
          <p className="text-sm text-gray-500 mt-1">
            结合专业 Study Plan 与本学期选课，实时模拟并反算达到目标 CGPA 所需绩点
          </p>
        </div>

        {hasSyncedInSession && (
          <div className="flex items-center gap-2 px-3 py-1.5 rounded-xl bg-emerald-50 border border-emerald-200/80 text-xs text-emerald-700">
            <span className="w-2 h-2 rounded-full bg-emerald-500" />
            <span className="font-medium">
              教务已同步{acSync.currentSemesterLabel ? ` · ${acSync.currentSemesterLabel}` : ''}
            </span>
            <button
              type="button"
              onClick={() => {
                setHasSyncedInSession(false);
                setShowImport(true);
              }}
              className="ml-1 text-[11px] text-emerald-600 hover:text-emerald-800 underline underline-offset-2"
            >
              重新同步
            </button>
          </div>
        )}
      </div>

      {/* 同步成功提示与警告 */}
      {importMessage && (
        <div className="px-4 py-3 bg-emerald-50 border border-emerald-200 rounded-2xl flex items-center justify-between gap-3">
          <p className="text-xs font-medium text-emerald-700">{importMessage}</p>
          <button
            type="button"
            onClick={() => setImportMessage(null)}
            className="text-xs text-emerald-500 hover:text-emerald-700"
          >
            ✕
          </button>
        </div>
      )}
      {importWarnings.length > 0 && (
        <div className="px-4 py-2.5 bg-amber-50 border border-amber-200 rounded-2xl space-y-0.5">
          {importWarnings.map((w, i) => (
            <p key={i} className="text-xs text-amber-700">• {w}</p>
          ))}
        </div>
      )}

      {/* 清理后的 1-Click 撤销条 */}
      {lastCleanedCourses.length > 0 && (
        <div className="px-4 py-3 bg-slate-900 text-white rounded-2xl flex items-center justify-between gap-3 shadow-sm">
          <p className="text-xs">
            已清理 {lastCleanedCourses.length} 门过期/已出成绩的未来课程（
            {lastCleanedCourses.map((c) => c.courseName).join('、')}）
          </p>
          <div className="flex items-center gap-3 flex-shrink-0">
            <button
              type="button"
              onClick={() => {
                restoreFutureCourses(lastCleanedCourses);
                setLastCleanedCourses([]);
              }}
              className="px-3 py-1 text-xs font-semibold bg-white text-slate-900 rounded-lg hover:bg-gray-100 transition-colors"
            >
              撤销
            </button>
            <button
              type="button"
              onClick={() => setLastCleanedCourses([])}
              className="text-xs text-slate-400 hover:text-white"
            >
              ✕
            </button>
          </div>
        </div>
      )}

      {/* 智能对账维护提醒条（自动识别已出成绩、学期过期、手打缩写 SE/ARM/Thesis 冲突） */}
      <ReconciliationBanner
        items={reconcileItems}
        onRemoveCourses={handleCleanReconciledCourses}
        onMarkAsRetake={handleMarkAsRetake}
        onDismissAll={dismissReconcileIds}
      />

      {/* CGPA和目标设置 */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
        <CGPADisplay />

        <div className="bg-white rounded-2xl shadow-sm border border-gray-200 p-6 flex flex-col justify-between">
          <div>
            <div className="flex items-center justify-between gap-2 mb-3">
              <h3 className="text-base font-semibold text-gray-900">目标设置</h3>
              <div className="flex flex-wrap gap-1.5">
                {TARGET_PRESETS.map((p) => (
                  <button
                    key={p.value}
                    type="button"
                    onClick={() => setTargetCGPA(p.value)}
                    className={`px-2 py-0.5 rounded-md text-[11px] font-medium transition-colors ${
                      Math.abs(targetCGPA - p.value) < 0.01
                        ? 'bg-primary-600 text-white'
                        : 'bg-gray-100 text-gray-600 hover:bg-gray-200'
                    }`}
                  >
                    {p.label}
                  </button>
                ))}
              </div>
            </div>
            <div>
              <label className="block text-xs font-medium text-gray-500 uppercase tracking-wider mb-1.5">
                目标 CGPA
              </label>
              <input
                type="number"
                min="0"
                max="4"
                step="0.1"
                value={targetCGPA}
                onChange={(e) => setTargetCGPA(parseFloat(e.target.value) || 0)}
                className="w-full border border-gray-200 rounded-xl px-4 py-2.5 text-2xl font-bold focus:ring-2 focus:ring-primary-500/20 focus:border-primary-400"
              />
            </div>

            {planResult && (
              <div className="mt-3 p-3 bg-gray-50 rounded-xl">
                <div className="flex justify-between text-sm">
                  <span className="text-gray-600">{activeScopeLabel}新课需要平均绩点</span>
                  <span
                    className={`font-semibold ${
                      planResult.requiredAverageGPA > 4.0
                        ? 'text-red-600'
                        : planResult.requiredAverageGPA > 3.5
                        ? 'text-orange-600'
                        : 'text-emerald-600'
                    }`}
                  >
                    {planResult.requiredAverageGPA.toFixed(2)}
                  </span>
                </div>
              </div>
            )}
          </div>

          {graduationProjection && (
            <div className="mt-3 pt-3 border-t border-gray-100 flex flex-wrap items-center justify-between gap-2 text-xs">
              <span className="text-gray-500">
                按 Study Plan 剩余{' '}
                <span className="font-semibold text-gray-700">
                  {graduationProjection.remainingGpaCredits}
                </span>{' '}
                计绩点学分
                {graduationProjection.remainingPassFailCredits > 0 && (
                  <span className="text-teal-700">
                    （另 {graduationProjection.remainingPassFailCredits} 分通过制不计绩点）
                  </span>
                )}
                ：
              </span>
              <div className="flex items-center gap-3">
                <span className="text-emerald-700 font-semibold">
                  全 4.0 上限 {graduationProjection.maxCGPA.toFixed(2)}
                </span>
                <span className="text-primary-600 font-medium">
                  均 3.7 → {graduationProjection.solid37CGPA.toFixed(2)}
                </span>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Study Plan 培养方案面板（未导入时提醒风险并引导导入；已导入时展示进度与学期浏览器） */}
      <StudyPlanPanel
        studyPlan={studyPlan}
        grades={grades}
        futureCourses={futureCourses}
        acSync={acSync}
        onOpenImport={() => setIsStudyPlanModalOpen(true)}
        onClearPlan={clearStudyPlan}
        onAddCoursesToFuture={addFutureCourses}
        onSetFutureCourseExcluded={(id, excluded) => updateFutureCourse(id, { excluded })}
        onSetFutureCoursesExcluded={setFutureCoursesExcluded}
        onSetEquivalency={setStudyPlanEquivalency}
        onUpdateGradeStatus={handleUpdateGradeStatus}
      />

      {/* 从教务系统同步本学期课程（若已在成绩页或本页同步过，则自动不显示此卡片） */}
      {renderAcSyncCard(false)}

      {/* 添加未来课程 + 已规划课程列表 */}
      <div className="bg-white rounded-2xl shadow-sm border border-gray-200 p-6">
        <div className="flex flex-wrap justify-between items-center gap-2 mb-4">
          <div>
            <h3 className="text-base font-semibold text-gray-900">规划课程列表</h3>
            <p className="text-xs text-gray-400 mt-0.5">
              {studyPlan
                ? '输入课程名或课号可自动联想 Study Plan 未修课程，填写课号与学期可自动防过期冲突'
                : '建议填写课程代码和目标学期，下学期导入成绩时可自动核销'}
            </p>
          </div>
          {futureCourses.length > 0 && (
            <button
              type="button"
              onClick={() => {
                if (confirm('确定要清空所有未来规划课程吗？')) {
                  clearFutureCourses();
                }
              }}
              className="text-xs font-medium text-red-500 hover:text-red-700 px-2.5 py-1 rounded-lg hover:bg-red-50 transition-colors"
            >
              清空全部课程
            </button>
          )}
        </div>

        <form onSubmit={handleAddCourse} className="grid grid-cols-1 sm:grid-cols-12 gap-2.5">
          {/* 课程名称（带 Study Plan 自动补全） */}
          <div className="sm:col-span-4 relative">
            <input
              type="text"
              placeholder={studyPlan ? '课程名称（支持联想 Study Plan）' : '课程名称'}
              value={newCourse.courseName}
              onFocus={() => setShowAutocomplete(true)}
              onBlur={() => setTimeout(() => setShowAutocomplete(false), 180)}
              onChange={(e) => {
                setNewCourse({ ...newCourse, courseName: e.target.value });
                setShowAutocomplete(true);
              }}
              className="w-full border border-gray-200 rounded-xl px-3 py-2 text-sm focus:ring-2 focus:ring-primary-500/20 focus:border-primary-400"
            />

            {showAutocomplete && autocompleteCandidates.length > 0 && (
              <div className="absolute left-0 right-0 top-full mt-1 z-20 bg-white border border-gray-200 rounded-xl shadow-lg overflow-hidden">
                {autocompleteCandidates.map((cand, idx) => (
                  <button
                    key={`${cand.courseCode}-${idx}`}
                    type="button"
                    onMouseDown={(e) => {
                      e.preventDefault();
                      setNewCourse({
                        ...newCourse,
                        courseName: cand.courseName,
                        courseCode: cand.courseCode,
                        credits: cand.credits,
                        semester: cand.semesterLabel,
                      });
                      setShowAutocomplete(false);
                    }}
                    className="w-full text-left px-3 py-2 hover:bg-primary-50 flex items-center justify-between gap-2 border-b border-gray-50 last:border-0"
                  >
                    <div className="min-w-0">
                      <p className="text-xs font-medium text-gray-900 truncate">
                        {cand.courseName}
                      </p>
                      <p className="text-[11px] text-gray-400 font-mono">
                        {cand.courseCode} · {cand.semesterLabel}
                      </p>
                    </div>
                    <span className="text-xs font-semibold text-primary-600 flex-shrink-0">
                      {cand.credits} 学分
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* 课程代码 */}
          <div className="sm:col-span-2">
            <input
              type="text"
              placeholder="课号（选填）"
              value={newCourse.courseCode}
              onChange={(e) =>
                setNewCourse({ ...newCourse, courseCode: e.target.value })
              }
              className="w-full border border-gray-200 rounded-xl px-3 py-2 text-sm font-mono focus:ring-2 focus:ring-primary-500/20 focus:border-primary-400"
            />
          </div>

          {/* 目标学期 */}
          <div className="sm:col-span-2">
            <input
              type="text"
              placeholder="学期如 2704"
              value={newCourse.semester}
              onChange={(e) =>
                setNewCourse({ ...newCourse, semester: e.target.value })
              }
              className="w-full border border-gray-200 rounded-xl px-3 py-2 text-sm font-mono focus:ring-2 focus:ring-primary-500/20 focus:border-primary-400"
            />
          </div>

          {/* 学分 */}
          <div className="sm:col-span-1">
            <input
              type="number"
              min="0.5"
              max="15"
              step="0.5"
              value={newCourse.credits}
              onChange={(e) =>
                setNewCourse({ ...newCourse, credits: parseFloat(e.target.value) || 0 })
              }
              className="w-full border border-gray-200 rounded-xl px-2.5 py-2 text-sm text-center focus:ring-2 focus:ring-primary-500/20 focus:border-primary-400"
              placeholder="学分"
              title="学分"
            />
          </div>

          {/* 难度 */}
          <div className="sm:col-span-2">
            <select
              value={newCourse.difficulty}
              onChange={(e) =>
                setNewCourse({
                  ...newCourse,
                  difficulty: e.target.value as 'easy' | 'medium' | 'hard',
                })
              }
              className="w-full border border-gray-200 rounded-xl px-2.5 py-2 text-sm focus:ring-2 focus:ring-primary-500/20 focus:border-primary-400"
            >
              <option value="easy">简单</option>
              <option value="medium">中等</option>
              <option value="hard">困难</option>
            </select>
          </div>

          {/* 添加按钮 */}
          <div className="sm:col-span-1">
            <button
              type="submit"
              className="w-full py-2 bg-primary-600 text-white text-sm font-medium rounded-xl hover:bg-primary-700 transition-colors"
            >
              添加
            </button>
          </div>
        </form>

        {/* 多学期作用域切换胶囊 */}
        {semesterBuckets.length > 1 && (
          <div className="mt-4 pt-3 border-t border-gray-100 flex flex-wrap items-center gap-1.5">
            <span className="text-xs text-gray-400 mr-1">模拟/规划范围：</span>
            <button
              type="button"
              onClick={() => setSelectedScope('all')}
              className={`px-3 py-1 rounded-lg text-xs font-medium transition-colors ${
                selectedScope === 'all'
                  ? 'bg-primary-600 text-white'
                  : 'bg-gray-100 text-gray-600 hover:bg-gray-200'
              }`}
            >
              {totalEnabledCount === futureCourses.length
                ? `全部（${futureCourses.length} 门 · ${totalEnabledCredits} 学分）`
                : `全部（已选 ${totalEnabledCount}/${futureCourses.length} 门 · ${totalEnabledCredits} 学分）`}
            </button>
            {semesterBuckets.map((b) => (
              <button
                key={b.key}
                type="button"
                onClick={() => setSelectedScope(b.key)}
                className={`px-3 py-1 rounded-lg text-xs font-medium transition-colors ${
                  selectedScope === b.key
                    ? 'bg-primary-600 text-white'
                    : 'bg-gray-100 text-gray-600 hover:bg-gray-200'
                }`}
              >
                {b.enabledCount === b.courses.length
                  ? `${b.label}（${b.courses.length} 门 · ${b.enabledCredits} 分）`
                  : `${b.label}（已选 ${b.enabledCount}/${b.courses.length} 门 · ${b.enabledCredits} 分）`}
              </button>
            ))}
          </div>
        )}

        {/* 已添加的课程列表（支持勾选/取消选中，取消选中后保留在列表内、暂不参与模拟） */}
        {scopedCourses.length > 0 && (
          <div className="mt-4 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2 px-1 pb-1 text-xs text-gray-500">
              <label className="inline-flex items-center gap-2 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={activeCourses.length === scopedCourses.length && scopedCourses.length > 0}
                  onChange={() => {
                    const allSelected = activeCourses.length === scopedCourses.length;
                    setFutureCoursesExcluded(
                      scopedCourses.map((c) => c.id),
                      allSelected
                    );
                  }}
                  className="w-4 h-4 rounded text-primary-600 focus:ring-primary-500 cursor-pointer"
                />
                <span>
                  已选中 <strong className="text-gray-800">{activeCourses.length}</strong> / {scopedCourses.length} 门 · 共{' '}
                  <strong className="text-primary-700">{activeGpaCredits}</strong> 计绩点学分
                  {activePassFailCredits > 0 && (
                    <span className="text-teal-700">
                      {' '}（另 {activePassFailCredits} 分通过制不计绩点）
                    </span>
                  )}
                </span>
              </label>

              <button
                type="button"
                onClick={() => {
                  const allSelected = activeCourses.length === scopedCourses.length;
                  setFutureCoursesExcluded(
                    scopedCourses.map((c) => c.id),
                    allSelected
                  );
                }}
                className="text-xs font-medium text-gray-500 hover:text-primary-700 transition-colors"
              >
                {activeCourses.length === scopedCourses.length ? '全部取消选中' : '全部选中'}
              </button>
            </div>

            {scopedCourses.map((course) => {
              const sourceBadge = getSourceBadge(course.source);
              const isSelected = !course.excluded;
              const isPassFail = isPassFailCourse(course);
              return (
                <div
                  key={course.id}
                  className={`flex flex-wrap items-center justify-between gap-2 rounded-xl px-4 py-2.5 transition-all ${
                    isSelected
                      ? 'bg-gray-50 border border-transparent'
                      : 'bg-gray-50/40 border border-dashed border-gray-200 opacity-70'
                  }`}
                >
                  <div className="flex items-center gap-2.5 flex-wrap min-w-0">
                    <input
                      type="checkbox"
                      checked={isSelected}
                      onChange={() =>
                        updateFutureCourse(course.id, { excluded: isSelected })
                      }
                      aria-label={
                        isSelected
                          ? `取消选中 ${course.courseName}`
                          : `选中 ${course.courseName}`
                      }
                      className="w-4 h-4 rounded text-primary-600 focus:ring-primary-500 cursor-pointer flex-shrink-0"
                    />
                    <span
                      className={`font-medium text-sm ${
                        isSelected ? 'text-gray-900' : 'text-gray-400 line-through'
                      }`}
                    >
                      {course.courseName}
                    </span>
                    {course.courseCode && (
                      <span className="text-[11px] text-gray-400 font-mono">
                        {course.courseCode}
                      </span>
                    )}
                    <span className="text-xs text-gray-500">
                      {course.credits} 学分
                    </span>
                    {!isSelected && (
                      <span className="text-[10px] px-1.5 py-0.5 rounded font-medium bg-gray-200/80 text-gray-500">
                        已取消选中 · 不计入模拟
                      </span>
                    )}
                    {course.semester && (
                      <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-white border border-gray-200 text-gray-600">
                        {formatSemesterLabel(course.semester)}
                      </span>
                    )}
                    {sourceBadge && (
                      <span className={`text-[10px] px-1.5 py-0.5 rounded font-medium ${sourceBadge.cls}`}>
                        {sourceBadge.text}
                      </span>
                    )}
                    {course.isGenElective && (
                      <span className="text-[10px] px-1.5 py-0.5 rounded font-medium bg-teal-50 text-teal-700">
                        通识占位
                      </span>
                    )}
                    {isPassFail && (
                      <span
                        className="text-[10px] px-1.5 py-0.5 rounded font-medium bg-teal-50 text-teal-700"
                        title="仅区分通过 / 不通过，计入毕业学分，不计入 CGPA"
                      >
                        通过制 · 不计绩点
                      </span>
                    )}
                    {course.plannedSemester &&
                      course.plannedSemester !== normalizeSemesterCode(course.semester) && (
                        <span className="text-[10px] px-1.5 py-0.5 rounded font-medium bg-amber-50 text-amber-700">
                          延修（原 {formatSemesterLabel(course.plannedSemester)}）
                        </span>
                      )}
                    {course.isRetake && (
                      <span
                        className={`text-[11px] px-2 py-0.5 rounded font-medium ${
                          course.isTransferRetake
                            ? 'bg-violet-100 text-violet-700'
                            : 'bg-purple-100 text-purple-700'
                        }`}
                      >
                        {course.isTransferRetake
                          ? '转学分重修（新增计绩点）'
                          : '重修（覆盖原成绩）'}
                      </span>
                    )}
                  </div>

                  <div className="flex items-center gap-2 flex-wrap">
                    {selectableSemesters.length > 0 && (
                      <select
                        value={normalizeSemesterCode(course.semester) || ''}
                        onChange={(e) =>
                          updateFutureCourse(course.id, {
                            semester: e.target.value || undefined,
                          })
                        }
                        aria-label={`${course.courseName} 目标学期`}
                        title="调整计划修读学期（支持提前修/延修排期）"
                        className="text-xs font-mono px-2 py-1 rounded-lg bg-white border border-gray-200 text-gray-600 cursor-pointer"
                      >
                        <option value="">未定学期</option>
                        {selectableSemesters.map((sc) => (
                          <option key={sc} value={sc}>
                            {formatSemesterLabel(sc)}
                          </option>
                        ))}
                      </select>
                    )}
                    <select
                      value={isPassFail ? 'pass_fail' : 'graded'}
                      onChange={(e) =>
                        updateFutureCourse(course.id, {
                          isPassFail: e.target.value === 'pass_fail',
                        })
                      }
                      aria-label={`${course.courseName} 计分方式`}
                      title="切换该课程是按绩点计入 CGPA 还是仅通过制（Pass/Fail）"
                      className={`text-xs px-2 py-1 rounded-lg border cursor-pointer ${
                        isPassFail
                          ? 'bg-teal-50 border-teal-200 text-teal-700 font-medium'
                          : 'bg-white border-gray-200 text-gray-600'
                      }`}
                    >
                      <option value="graded">计绩点</option>
                      <option value="pass_fail">通过制 P/F</option>
                    </select>
                    {!isPassFail && (
                      <select
                        value={course.estimatedDifficulty || 'medium'}
                        onChange={(e) =>
                          updateFutureCourse(course.id, {
                            estimatedDifficulty: e.target.value as 'easy' | 'medium' | 'hard',
                          })
                        }
                        aria-label={`${course.courseName} 难度`}
                        className="text-xs px-2 py-1 rounded-lg bg-white border border-gray-200 text-gray-600 cursor-pointer"
                      >
                        <option value="easy">简单</option>
                        <option value="medium">中等</option>
                        <option value="hard">困难</option>
                      </select>
                    )}
                    <button
                      type="button"
                      onClick={() =>
                        updateFutureCourse(course.id, { excluded: isSelected })
                      }
                      className={`px-2.5 py-1 rounded-lg text-xs font-medium transition-colors ${
                        isSelected
                          ? 'text-gray-600 bg-white border border-gray-200 hover:bg-gray-100 hover:text-gray-900'
                          : 'text-primary-700 bg-primary-50 hover:bg-primary-100'
                      }`}
                      title={
                        isSelected
                          ? '取消选中（保留在列表中，暂不参与 CGPA 模拟与 Study Plan 规划学分）'
                          : '重新选中参与 CGPA 模拟与规划'
                      }
                    >
                      {isSelected ? '取消选中' : '重新选中'}
                    </button>
                    <button
                      type="button"
                      onClick={() => removeFutureCourse(course.id)}
                      className="text-gray-300 hover:text-red-500 p-1 rounded-md hover:bg-red-50 transition-colors"
                      title="从列表彻底删除"
                      aria-label={`从列表彻底删除 ${course.courseName}`}
                    >
                      <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={2}>
                        <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
                      </svg>
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* 当列表有课程但全部被取消选中时的轻量提示 */}
      {scopedCourses.length > 0 && activeCourses.length === 0 && (
        <div className="bg-white rounded-2xl shadow-sm border border-dashed border-gray-200 px-6 py-8 text-center">
          <p className="text-sm font-medium text-gray-700">
            当前范围的 {scopedCourses.length} 门课程均已取消选中
          </p>
          <p className="text-xs text-gray-400 mt-1">
            勾选上方任意课程即可恢复 CGPA 实时模拟与目标反算
          </p>
          <button
            type="button"
            onClick={() =>
              setFutureCoursesExcluded(
                scopedCourses.map((c) => c.id),
                false
              )
            }
            className="mt-3 px-4 py-1.5 text-xs font-medium text-primary-700 bg-primary-50 hover:bg-primary-100 rounded-lg transition-colors"
          >
            全部重新选中
          </button>
        </div>
      )}

      {/* 实时成绩模拟 */}
      {activeCourses.length > 0 && (
        <div className="bg-white rounded-2xl shadow-sm border border-gray-200 overflow-hidden">
          <div className="px-6 py-4 border-b border-gray-200 flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="text-base font-semibold text-gray-900">
                {activeScopeLabel}成绩模拟
              </h3>
              <p className="text-xs text-gray-500 mt-0.5">
                调整每门课的预期绩点，实时查看完成所选规划后的 CGPA
              </p>
            </div>
            <div className="flex gap-2">
              {gpaActiveCourses.length > 0 && (
                <>
                  <button
                    type="button"
                    onClick={() => handleSimReset('A')}
                    className="px-3 py-1.5 text-xs font-medium text-gray-600 bg-gray-100 hover:bg-gray-200 rounded-lg transition-colors"
                  >
                    全部重置为 4.0
                  </button>
                  <button
                    type="button"
                    onClick={() => handleSimReset('B')}
                    className="px-3 py-1.5 text-xs font-medium text-gray-600 bg-gray-100 hover:bg-gray-200 rounded-lg transition-colors"
                  >
                    全部重置为 3.0
                  </button>
                </>
              )}
            </div>
          </div>

          {/* CGPA 对比横幅 */}
          <div className="px-6 py-5 bg-gradient-to-br from-primary-50/40 via-white to-white border-b border-gray-100">
            <div className="grid grid-cols-3 gap-4 items-center">
              <div className="text-center">
                <p className="text-[11px] font-medium text-gray-400 uppercase tracking-wider">
                  当前 CGPA
                </p>
                <p className="text-3xl font-bold text-gray-700 mt-1">
                  {simulationResult.currentCGPA.toFixed(2)}
                </p>
              </div>
              <div className="text-center">
                <svg
                  className="mx-auto w-6 h-6 text-gray-300"
                  fill="none"
                  stroke="currentColor"
                  viewBox="0 0 24 24"
                  strokeWidth={2}
                >
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    d="M17 8l4 4m0 0l-4 4m4-4H3"
                  />
                </svg>
                <p
                  className={`text-xs font-semibold mt-1 ${
                    simulationResult.delta > 0
                      ? 'text-emerald-600'
                      : simulationResult.delta < 0
                      ? 'text-red-500'
                      : 'text-gray-400'
                  }`}
                >
                  {simulationResult.delta > 0
                    ? `+${simulationResult.delta.toFixed(2)}`
                    : simulationResult.delta.toFixed(2)}
                </p>
              </div>
              <div className="text-center">
                <p className="text-[11px] font-medium text-primary-500 uppercase tracking-wider">
                  {activeScopeLabel}结束后
                </p>
                <p className="text-4xl font-extrabold text-primary-700 mt-1">
                  {simulationResult.simulatedCGPA.toFixed(2)}
                </p>
              </div>
            </div>
            {gpaActiveCourses.length === 0 && passFailActiveCourses.length > 0 && (
              <p className="text-center text-xs text-teal-700 bg-teal-50/80 border border-teal-100 rounded-lg px-3 py-2 mt-4">
                当前模拟范围仅包含通过制课程（不计入 CGPA），通过后仅计入毕业学分，不会改变 CGPA。
              </p>
            )}
          </div>

          {/* 每门课的绩点选择（通过制课程仅展示 通过/不通过 切换，不计入 CGPA） */}
          <div className="divide-y divide-gray-100">
            {activeCourses.map((course) => {
              const isPassFail = isPassFailCourse(course);
              const pfState = simPassFail[course.id] || 'P';
              const letter = simGrades[course.id] || 'A';
              const gp = GRADE_POINT_MAP[letter];
              return (
                <div
                  key={course.id}
                  className="px-6 py-3 flex items-center justify-between gap-3 hover:bg-gray-50/50 transition-colors"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <p className="text-sm font-medium text-gray-900 truncate">
                        {course.courseName}
                      </p>
                      {isPassFail && (
                        <span className="px-1.5 py-0.5 rounded text-[10px] font-medium bg-teal-50 text-teal-700 flex-shrink-0">
                          通过制 · 不计绩点
                        </span>
                      )}
                      {course.isRetake && !isPassFail && (
                        <span className="px-1.5 py-0.5 rounded text-[10px] font-medium bg-purple-50 text-purple-600 flex-shrink-0">
                          重修
                        </span>
                      )}
                    </div>
                    <p className="text-[11px] text-gray-400 mt-0.5">
                      {course.courseCode && (
                        <span className="font-mono mr-2">{course.courseCode}</span>
                      )}
                      {course.semester && (
                        <span className="font-mono mr-2">
                          {formatSemesterLabel(course.semester)}
                        </span>
                      )}
                      {course.credits} 学分
                      {isPassFail && (
                        <span className="ml-2 text-teal-600">
                          {pfState === 'P'
                            ? '· 通过获毕业学分，不影响 CGPA'
                            : '· 不通过不获学分（需重修），不影响 CGPA'}
                        </span>
                      )}
                    </p>
                  </div>
                  {isPassFail ? (
                    <div className="inline-flex rounded-lg border border-gray-200 overflow-hidden text-xs font-semibold flex-shrink-0">
                      <button
                        type="button"
                        onClick={() =>
                          setSimPassFail((prev) => ({ ...prev, [course.id]: 'P' }))
                        }
                        className={`px-3 py-1 transition-colors ${
                          pfState === 'P'
                            ? 'bg-emerald-600 text-white'
                            : 'bg-white text-gray-500 hover:bg-gray-50'
                        }`}
                      >
                        通过 P
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          setSimPassFail((prev) => ({ ...prev, [course.id]: 'NP' }))
                        }
                        className={`px-3 py-1 transition-colors border-l border-gray-200 ${
                          pfState === 'NP'
                            ? 'bg-amber-600 text-white'
                            : 'bg-white text-gray-500 hover:bg-gray-50'
                        }`}
                      >
                        不通过
                      </button>
                    </div>
                  ) : (
                    <select
                      value={gp}
                      onChange={(e) =>
                        handleSimGradeChange(course.id, parseFloat(e.target.value))
                      }
                      className={`px-3 py-1 rounded-md text-sm font-semibold border-0 cursor-pointer focus:ring-2 focus:ring-primary-300 ${getGradeStyle(
                        gp
                      )}`}
                    >
                      {ALL_GRADE_POINTS.map((p) => (
                        <option key={p} value={p}>
                          {p.toFixed(1)}
                        </option>
                      ))}
                    </select>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Loading */}
      {isLoading && (
        <div className="text-center py-8 text-gray-400 text-sm">分析中...</div>
      )}

      {/* Error */}
      {error && (
        <div className="px-4 py-3 bg-red-50 border border-red-200 rounded-2xl">
          <p className="text-sm text-red-600">{error}</p>
        </div>
      )}

      {/* 规划建议 */}
      {planResult && (
        <>
          {!planResult.isAchievable && (
            <div className="bg-red-50 border border-red-200 rounded-2xl p-4">
              <div className="flex">
                <svg
                  className="h-5 w-5 text-red-400 flex-shrink-0"
                  viewBox="0 0 20 20"
                  fill="currentColor"
                >
                  <path
                    fillRule="evenodd"
                    d="M10 18a8 8 0 100-16 8 8 0 000 16zM8.707 7.293a1 1 0 00-1.414 1.414L8.586 10l-1.293 1.293a1 1 0 101.414 1.414L10 11.414l1.293 1.293a1 1 0 001.414-1.414L11.414 10l1.293-1.293a1 1 0 00-1.414-1.414L10 8.586 8.707 7.293z"
                    clipRule="evenodd"
                  />
                </svg>
                <div className="ml-3">
                  <h3 className="text-sm font-medium text-red-800">
                    目标无法达成
                  </h3>
                  <p className="mt-1 text-xs text-red-700">
                    即使当前规划范围内所有新课程都拿 4.0，也无法达到目标 CGPA。可以尝试载入更多后续学期课程或结合重修规划。
                  </p>
                </div>
              </div>
            </div>
          )}

          {/* 成绩分配建议 */}
          <div className="bg-white rounded-2xl shadow-sm border border-gray-200 overflow-hidden">
            <div className="px-6 py-4 border-b border-gray-200">
              <h3 className="text-base font-semibold text-gray-900">
                建议成绩分配
              </h3>
              <p className="text-xs text-gray-500">
                根据课程难度和目标 CGPA 计算的建议成绩
              </p>
            </div>

            <div className="divide-y divide-gray-100">
              {planResult.suggestions.map((suggestion, index) => (
                <div
                  key={index}
                  className="px-6 py-3.5 flex items-center justify-between"
                >
                  <div>
                    <h4 className="font-medium text-sm text-gray-900">
                      {suggestion.courseName}
                    </h4>
                    <p className="text-xs text-gray-500">
                      {suggestion.credits} 学分 · 最低可接受绩点:{' '}
                      {GRADE_POINT_MAP[suggestion.minAcceptableGrade].toFixed(1)}
                    </p>
                  </div>
                  <div className="flex items-center space-x-3">
                    <span
                      className={`px-2 py-0.5 rounded-full text-xs font-medium ${getFlexibilityColor(
                        suggestion.flexibility
                      )}`}
                    >
                      {getFlexibilityText(suggestion.flexibility)}
                    </span>
                    <div className="text-center">
                      <p className="text-[11px] text-gray-400">建议绩点</p>
                      <p className="text-xl font-bold text-primary-600">
                        {suggestion.suggestedGradePoint.toFixed(1)}
                      </p>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* 场景分析 */}
          <div className="bg-white rounded-2xl shadow-sm border border-gray-200 overflow-hidden">
            <div className="px-6 py-4 border-b border-gray-200">
              <h3 className="text-base font-semibold text-gray-900">场景分析</h3>
              <p className="text-xs text-gray-500">不同努力程度下的预期结果</p>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 divide-y md:divide-y-0 md:divide-x divide-gray-200">
              {planResult.scenarios.map((scenario, index) => {
                const isToggleable =
                  scenario.kind === 'maintain' || scenario.kind === 'target';
                const isExpanded =
                  isToggleable && expandedScenario === scenario.kind;

                return (
                  <div key={index} className="p-6 flex flex-col items-center text-center">
                    <h4 className="font-medium text-gray-900">{scenario.name}</h4>
                    <p className="text-xs text-gray-500 mt-1 min-h-[36px]">
                      {scenario.description}
                    </p>

                    {isToggleable && scenario.requiredAvgGPA !== undefined ? (
                      <>
                        <p
                          className={`text-3xl font-bold mt-4 ${
                            !scenario.isAchievable
                              ? 'text-red-500'
                              : scenario.requiredAvgGPA > 3.7
                              ? 'text-orange-500'
                              : scenario.requiredAvgGPA > 3.0
                              ? 'text-amber-500'
                              : 'text-emerald-600'
                          }`}
                        >
                          {scenario.isAchievable
                            ? scenario.requiredAvgGPA.toFixed(2)
                            : '—'}
                        </p>
                        <p className="text-xs text-gray-500 mt-1">
                          {scenario.isAchievable
                            ? '新课需平均绩点'
                            : '即使全 A 也无法达成'}
                        </p>

                        {scenario.isAchievable && (
                          <p className="text-[11px] text-gray-400 mt-2">
                            预期 CGPA{' '}
                            <span className="font-medium text-gray-600">
                              {scenario.resultingCGPA.toFixed(2)}
                            </span>
                          </p>
                        )}

                        <button
                          type="button"
                          onClick={() =>
                            setExpandedScenario((prev) =>
                              prev === scenario.kind
                                ? null
                                : (scenario.kind as 'maintain' | 'target')
                            )
                          }
                          className="mt-4 px-3 py-1.5 text-xs font-medium text-primary-700 bg-primary-50 hover:bg-primary-100 rounded-lg transition-colors"
                        >
                          {isExpanded ? '收起建议分配' : '查看建议分配'}
                        </button>
                      </>
                    ) : (
                      <>
                        <p className="text-3xl font-bold text-primary-600 mt-4">
                          {scenario.resultingCGPA.toFixed(2)}
                        </p>
                        <p className="text-xs text-gray-500 mt-1">预期 CGPA</p>
                      </>
                    )}
                  </div>
                );
              })}
            </div>

            {/* 展开的建议分配面板 */}
            {expandedScenario &&
              (() => {
                const scn = planResult.scenarios.find(
                  (s) => s.kind === expandedScenario
                );
                if (!scn) return null;

                return (
                  <div className="border-t border-gray-200 bg-gray-50/40 p-6">
                    <div className="flex items-start justify-between mb-3">
                      <div>
                        <h4 className="text-sm font-semibold text-gray-900">
                          {scn.name} · 建议成绩分配
                        </h4>
                        <p className="text-[12px] text-gray-500 mt-0.5">
                          {scn.isAchievable === false
                            ? '该场景下即使全 A 也无法达成，以下为最大化分配示例'
                            : `按课程难度分摊到平均 ${scn.requiredAvgGPA?.toFixed(2)} 的一种分配方式`}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => setExpandedScenario(null)}
                        aria-label="关闭建议分配"
                        title="关闭建议分配"
                        className="text-xs text-gray-400 hover:text-gray-600"
                      >
                        ✕
                      </button>
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                      {activeCourses.map((course) => {
                        const grade = scn.gradeDistribution[course.id];
                        if (!grade) return null;
                        return (
                          <div
                            key={course.id}
                            className="flex items-center justify-between bg-white border border-gray-200 rounded-xl px-3 py-2"
                          >
                            <div className="min-w-0 flex-1 mr-3">
                              <p className="text-sm font-medium text-gray-900 truncate">
                                {course.courseName}
                              </p>
                              <p className="text-[11px] text-gray-400">
                                {course.credits} 学分
                                {course.isRetake && ' · 重修'}
                              </p>
                            </div>
                            <span className="text-base font-bold text-primary-600 px-2 py-0.5 bg-primary-50 rounded">
                              {GRADE_POINT_MAP[grade].toFixed(1)}
                            </span>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                );
              })()}
          </div>
        </>
      )}

      {/* Study Plan 导入弹窗 */}
      <StudyPlanImportModal
        isOpen={isStudyPlanModalOpen}
        hasExistingPlan={Boolean(studyPlan)}
        onClose={() => setIsStudyPlanModalOpen(false)}
        onConfirm={handleStudyPlanConfirm}
      />
    </div>
  );
}
