import { useState, useEffect, useMemo, useCallback } from 'react';
import { Link } from 'react-router-dom';
import { v4 as uuidv4 } from 'uuid';
import { useGradeStore } from '../store/useGradeStore';
import { CGPADisplay } from '../components/grade/CGPADisplay';
import type { FutureCourse, Grade, LetterGrade, RetakeRecommendation } from '../types/grade';
import {
  ALL_GRADE_POINTS,
  GRADE_POINT_MAP,
  gradePointToLetterGrade,
  isGradeCountedInCGPA,
  normalizeCourseCode,
  normalizeSemesterCode,
} from '../types/grade';
import { calculateCGPA } from '../utils/cgpaCalculator';
import { getLatestGradedSemester } from '../utils/courseReconciliation';

const TARGET_PRESETS = [
  { label: '3.0 二等上', value: 3.0 },
  { label: '3.5 奖学金', value: 3.5 },
  { label: '3.7 一等荣誉', value: 3.7 },
];

export function RetakePlanningPage() {
  const {
    grades,
    targetCGPA,
    setTargetCGPA,
    cgpaResult,
    futureCourses,
    addFutureCourses,
    updateFutureCourse,
    acSync,
  } = useGradeStore();

  const [recommendations, setRecommendations] = useState<RetakeRecommendation[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [isAchievable, setIsAchievable] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // 筛选与排除状态
  const [maxCurrentGP, setMaxCurrentGP] = useState<number>(4.0);
  const [excludedIds, setExcludedIds] = useState<string[]>([]);

  // 组合重修模拟：勾选 courseId → 预期重修绩点
  const [selectedRetakes, setSelectedRetakes] = useState<Record<string, number>>({});
  const [feedback, setFeedback] = useState<string | null>(null);

  const fetchRecommendations = useCallback(async () => {
    setIsLoading(true);
    setError(null);
    try {
      const response = await fetch(
        `${import.meta.env.VITE_API_BASE_URL || ''}/api/v1/planning/retake`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            grades,
            targetCGPA,
            maxRetakeCourses: 30,
            excludeCourses: excludedIds,
          }),
        }
      );
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const result = await response.json();
      if (result.success) {
        setRecommendations(result.data.recommendations);
        setIsAchievable(result.data.isAchievable);
      }
    } catch {
      setError('获取重修建议失败，请稍后重试');
    } finally {
      setIsLoading(false);
    }
  }, [grades, targetCGPA, excludedIds]);

  useEffect(() => {
    if (grades.length > 0) {
      fetchRecommendations();
    } else {
      setRecommendations([]);
    }
  }, [grades.length, fetchRecommendations]);

  // 可转学分 / 免修但尚未计入 CGPA 的课程（转专业学生可考虑放弃转学分、重修拿正式绩点；
  // 排除 Pass/Fail 仅通过制课程如 Industrial Training / MPU4.1，这类课程重修也不会计入 CGPA）
  const transferRetakeCandidates = useMemo(
    () =>
      grades.filter(
        (g) =>
          g.gradeStatus === 'credit_transfer' ||
          g.gradeStatus === 'exempt'
      ),
    [grades]
  );

  const visibleRecommendations = useMemo(
    () => recommendations.filter((r) => r.currentGradePoint <= maxCurrentGP + 0.001),
    [recommendations, maxCurrentGP]
  );

  const findExistingFutureRetake = (courseId: string, courseCode?: string, courseName?: string) => {
    const normCode = normalizeCourseCode(courseCode);
    return futureCourses.find(
      (fc) =>
        !fc.excluded &&
        (fc.originalGradeId === courseId ||
          (normCode && normalizeCourseCode(fc.courseCode) === normCode) ||
          (courseName && fc.courseName.trim().toLowerCase() === courseName.trim().toLowerCase()))
    );
  };

  // 组合重修模拟结果（同时支持普通低分重修 + 转学分重修拿绩点）
  const comboSimulation = useMemo(() => {
    const selectedIds = Object.keys(selectedRetakes);
    if (selectedIds.length === 0 || !cgpaResult) return null;

    const simGrades: Grade[] = [...grades];
    for (const id of selectedIds) {
      const targetGP = selectedRetakes[id];
      const targetLetter: LetterGrade = gradePointToLetterGrade(targetGP);
      const orig = grades.find((g) => g.id === id);
      if (!orig) continue;

      simGrades.push({
        id: `sim-retake-${id}`,
        courseCode: orig.courseCode,
        courseName: orig.courseName,
        credits: orig.credits,
        letterGrade: targetLetter,
        gradePoint: GRADE_POINT_MAP[targetLetter],
        gradeStatus: 'graded',
        isRetake: true,
      });
    }

    const res = calculateCGPA(simGrades);
    return {
      count: selectedIds.length,
      currentCGPA: cgpaResult.cgpa,
      simulatedCGPA: res.cgpa,
      delta: res.cgpa - cgpaResult.cgpa,
    };
  }, [selectedRetakes, grades, cgpaResult]);

  const toggleSelectForSim = (courseId: string, defaultGP = 4.0) => {
    setSelectedRetakes((prev) => {
      const next = { ...prev };
      if (next[courseId] !== undefined) delete next[courseId];
      else next[courseId] = defaultGP;
      return next;
    });
  };

  const buildFutureRetakeFromGrade = (grade: Grade): FutureCourse => {
    const baseline = getLatestGradedSemester(grades);
    const isTransferRetake = !isGradeCountedInCGPA(grade);
    return {
      id: uuidv4(),
      courseName: grade.courseName,
      courseCode: grade.courseCode || undefined,
      credits: grade.credits,
      estimatedDifficulty: 'medium',
      source: 'manual',
      semester: normalizeSemesterCode(acSync.currentSemester) || undefined,
      baselineSemester: baseline || undefined,
      isRetake: true,
      isTransferRetake,
      originalGradeId: grade.id,
      originalGradeSnapshot: {
        gradePoint: grade.gradePoint,
        letterGrade: grade.letterGrade,
        semester: normalizeSemesterCode(grade.semester) || undefined,
      },
      addedAt: Date.now(),
    };
  };

  const handleToggleSendToFuture = (grade: Grade) => {
    const existing = findExistingFutureRetake(grade.id, grade.courseCode, grade.courseName);
    if (existing) {
      updateFutureCourse(existing.id, { excluded: true });
      setFeedback(`已取消选中「${grade.courseName}」`);
      return;
    }
    const { added } = addFutureCourses([buildFutureRetakeFromGrade(grade)]);
    if (added.length > 0) {
      setFeedback(
        !isGradeCountedInCGPA(grade)
          ? `已将转学分/免修课「${grade.courseName}」加入未来规划（重修拿正式绩点后将新增计入 CGPA 分母）`
          : `已将「${grade.courseName}」加入「未来规划」作为重修课程`
      );
    }
  };

  const handleSendAllSelectedToFuture = () => {
    const selectedIds = Object.keys(selectedRetakes);
    const toAdd: FutureCourse[] = [];
    for (const id of selectedIds) {
      const g = grades.find((gr) => gr.id === id);
      if (g) toAdd.push(buildFutureRetakeFromGrade(g));
    }
    if (toAdd.length === 0) return;
    const { added, skipped } = addFutureCourses(toAdd);
    setFeedback(
      `已批量加入 ${added.length} 门重修课到「未来规划」${
        skipped > 0 ? `（跳过 ${skipped} 门已存在）` : ''
      }`
    );
  };

  if (grades.length === 0) {
    return (
      <div className="text-center py-16">
        <div className="w-16 h-16 mx-auto rounded-2xl bg-gray-100 flex items-center justify-center mb-4">
          <svg className="w-8 h-8 text-gray-400" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.5}>
            <path strokeLinecap="round" strokeLinejoin="round" d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
          </svg>
        </div>
        <h2 className="text-lg font-semibold text-gray-900 mb-1">暂无成绩数据</h2>
        <p className="text-sm text-gray-400 mb-4">请先在「成绩录入」页面导入或添加成绩</p>
        <Link
          to="/"
          className="inline-block px-4 py-2 text-sm font-medium text-white bg-primary-600 hover:bg-primary-700 rounded-xl transition-colors"
        >
          前往成绩录入
        </Link>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-gray-900 tracking-tight">重修规划</h1>
          <p className="text-sm text-gray-400 mt-0.5">
            按 CGPA 提升性价比排序，支持多门组合模拟并一键加入「未来规划」
          </p>
        </div>
        <Link
          to="/future"
          className="px-3.5 py-2 text-xs font-medium text-primary-700 bg-primary-50 hover:bg-primary-100 rounded-xl transition-colors"
        >
          前往未来规划联算 →
        </Link>
      </div>

      {/* CGPA + Target */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
        <CGPADisplay />

        <div className="rounded-2xl bg-white border border-gray-200 shadow-sm p-5 flex flex-col justify-between">
          <div>
            <p className="text-xs font-medium text-gray-500 uppercase tracking-wider mb-2">
              目标 CGPA
            </p>
            <input
              type="number"
              min="0"
              max="4"
              step="0.1"
              value={targetCGPA}
              onChange={(e) => setTargetCGPA(parseFloat(e.target.value) || 0)}
              className="w-full text-4xl font-extrabold text-gray-900 border-0 p-0 focus:ring-0 bg-transparent"
            />
            {cgpaResult && (
              <div className="mt-2 flex items-center gap-2">
                {targetCGPA > cgpaResult.cgpa ? (
                  <span className="text-xs font-medium px-2 py-1 rounded-lg bg-orange-50 text-orange-600">
                    差距 +{(targetCGPA - cgpaResult.cgpa).toFixed(2)} CGPA
                  </span>
                ) : (
                  <span className="text-xs font-medium px-2 py-1 rounded-lg bg-emerald-50 text-emerald-600">
                    已达成
                  </span>
                )}
              </div>
            )}
          </div>

          <div className="mt-4 pt-3 border-t border-gray-100 flex flex-wrap gap-1.5">
            {TARGET_PRESETS.map((p) => (
              <button
                key={p.value}
                type="button"
                onClick={() => setTargetCGPA(p.value)}
                className={`px-2.5 py-1 rounded-lg text-xs font-medium transition-colors ${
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
      </div>

      {feedback && (
        <div className="px-4 py-3 bg-emerald-50 border border-emerald-200 rounded-2xl flex items-center justify-between gap-2">
          <p className="text-xs font-medium text-emerald-700">{feedback}</p>
          <button
            type="button"
            onClick={() => setFeedback(null)}
            className="text-xs text-emerald-500 hover:text-emerald-700"
          >
            ✕
          </button>
        </div>
      )}

      {/* 组合重修模拟实时条 */}
      {comboSimulation && (
        <div className="rounded-2xl bg-gradient-to-r from-primary-600 to-indigo-600 p-5 text-white shadow-md flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-6 flex-wrap">
            <div>
              <p className="text-[11px] text-white/70 uppercase tracking-wider">
                组合重修模拟（已勾选 {comboSimulation.count} 门）
              </p>
              <div className="flex items-baseline gap-3 mt-1">
                <span className="text-xl font-semibold text-white/80">
                  {comboSimulation.currentCGPA.toFixed(2)}
                </span>
                <span className="text-white/60">→</span>
                <span className="text-3xl font-extrabold">
                  {comboSimulation.simulatedCGPA.toFixed(2)}
                </span>
                <span className="px-2 py-0.5 rounded-lg text-xs font-semibold bg-white/20">
                  {comboSimulation.delta >= 0
                    ? `+${comboSimulation.delta.toFixed(2)}`
                    : comboSimulation.delta.toFixed(2)}{' '}
                  CGPA
                </span>
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setSelectedRetakes({})}
              className="px-3 py-2 text-xs font-medium text-white/90 bg-white/15 hover:bg-white/25 rounded-xl transition-colors"
            >
              清空勾选
            </button>
            <button
              type="button"
              onClick={handleSendAllSelectedToFuture}
              className="px-4 py-2 text-xs font-semibold text-primary-700 bg-white hover:bg-gray-100 rounded-xl shadow-xs transition-colors"
            >
              批量加入未来规划
            </button>
          </div>
        </div>
      )}

      {/* Warning */}
      {!isAchievable && (
        <div className="flex items-center gap-3 p-4 bg-amber-50 border border-amber-200 rounded-2xl">
          <svg className="w-5 h-5 text-amber-500 flex-shrink-0" viewBox="0 0 20 20" fill="currentColor">
            <path fillRule="evenodd" d="M8.257 3.099c.765-1.36 2.722-1.36 3.486 0l5.58 9.92c.75 1.334-.213 2.98-1.742 2.98H4.42c-1.53 0-2.493-1.646-1.743-2.98l5.58-9.92zM11 13a1 1 0 11-2 0 1 1 0 012 0zm-1-8a1 1 0 00-1 1v3a1 1 0 002 0V6a1 1 0 00-1-1z" clipRule="evenodd" />
          </svg>
          <div>
            <p className="text-sm font-medium text-amber-800">仅靠重修可能无法达到目标</p>
            <p className="text-xs text-amber-600 mt-0.5">
              建议点击上方「加入未来规划」，与后续新课放在一起联合测算
            </p>
          </div>
        </div>
      )}

      {/* Error */}
      {error && (
        <div className="px-4 py-3 bg-red-50 border border-red-200 rounded-2xl">
          <p className="text-sm text-red-600">{error}</p>
        </div>
      )}

      {/* Recommendations */}
      <div className="rounded-2xl bg-white border border-gray-200 shadow-sm overflow-hidden">
        <div className="px-5 py-4 border-b border-gray-100 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-base font-semibold text-gray-900">推荐重修顺序</h3>
            <p className="text-xs text-gray-400 mt-0.5">
              勾选多门课可实时模拟组合提分，点击右侧按钮可直接送入未来规划
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-xs text-gray-400 mr-1">筛选原绩点：</span>
            {[
              { label: '全部', value: 4.0 },
              { label: '≤ 3.0', value: 3.0 },
              { label: '≤ 2.7', value: 2.7 },
              { label: '≤ 2.0', value: 2.0 },
            ].map((opt) => (
              <button
                key={opt.value}
                type="button"
                onClick={() => setMaxCurrentGP(opt.value)}
                className={`px-2.5 py-1 rounded-lg text-xs font-medium transition-colors ${
                  maxCurrentGP === opt.value
                    ? 'bg-primary-600 text-white'
                    : 'bg-gray-100 text-gray-600 hover:bg-gray-200'
                }`}
              >
                {opt.label}
              </button>
            ))}
            {excludedIds.length > 0 && (
              <button
                type="button"
                onClick={() => setExcludedIds([])}
                className="px-2.5 py-1 rounded-lg text-xs font-medium text-amber-700 bg-amber-50 hover:bg-amber-100"
              >
                恢复已排除（{excludedIds.length}）
              </button>
            )}
          </div>
        </div>

        {isLoading ? (
          <div className="p-12 text-center text-gray-400 text-sm">分析中...</div>
        ) : visibleRecommendations.length === 0 ? (
          <div className="p-12 text-center text-gray-400 text-sm">
            {cgpaResult && targetCGPA <= cgpaResult.cgpa
              ? '已达到目标，无需重修'
              : '当前筛选条件下没有可重修的课程'}
          </div>
        ) : (
          <div className="divide-y divide-gray-100">
            {visibleRecommendations.map((rec, index) => {
              const gradeObj = grades.find((g) => g.id === rec.courseId);
              const existingFuture = findExistingFutureRetake(
                rec.courseId,
                rec.courseCode,
                rec.courseName
              );
              const isChecked = selectedRetakes[rec.courseId] !== undefined;
              const simGP = selectedRetakes[rec.courseId] ?? 4.0;

              return (
                <div
                  key={rec.courseId}
                  className={`px-5 py-4 transition-colors ${
                    isChecked ? 'bg-primary-50/35' : 'hover:bg-gray-50/50'
                  }`}
                >
                  <div className="flex flex-wrap items-start gap-3">
                    <input
                      type="checkbox"
                      checked={isChecked}
                      onChange={() => toggleSelectForSim(rec.courseId, 4.0)}
                      className="mt-1.5 w-4 h-4 rounded text-primary-600 focus:ring-primary-500 cursor-pointer"
                      aria-label={`勾选模拟重修 ${rec.courseName}`}
                    />
                    <div className="flex-shrink-0 w-7 h-7 rounded-lg bg-primary-100 text-primary-700 flex items-center justify-center font-bold text-xs mt-0.5">
                      {index + 1}
                    </div>
                    <div className="flex-1 min-w-[200px]">
                      <div className="flex items-center gap-2 flex-wrap">
                        <h4 className="font-medium text-sm text-gray-900">{rec.courseName}</h4>
                        {rec.courseCode && (
                          <span className="text-[11px] font-mono text-gray-400">
                            {rec.courseCode}
                          </span>
                        )}
                      </div>
                      <p className="text-xs text-gray-500 mt-0.5">
                        {rec.credits} 学分 · 当前 {rec.currentGradePoint.toFixed(1)} → 单科达标需{' '}
                        {GRADE_POINT_MAP[rec.requiredGrade].toFixed(1)}
                        {rec.resultingCGPA !== undefined && (
                          <span className="ml-1.5 text-emerald-700 font-medium">
                            （拿 4.0 后 CGPA → {rec.resultingCGPA.toFixed(2)}）
                          </span>
                        )}
                      </p>
                      <p className="text-xs text-gray-400 mt-1 leading-relaxed">{rec.reasoning}</p>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 flex-shrink-0">
                      {isChecked && (
                        <div className="flex items-center gap-1 text-xs">
                          <span className="text-gray-400">模拟拿</span>
                          <select
                            value={simGP}
                            onChange={(e) =>
                              setSelectedRetakes((prev) => ({
                                ...prev,
                                [rec.courseId]: parseFloat(e.target.value),
                              }))
                            }
                            className="px-2 py-1 rounded-lg bg-white border border-primary-200 text-primary-700 font-semibold text-xs"
                          >
                            {ALL_GRADE_POINTS.filter((p) => p > rec.currentGradePoint).map((p) => (
                              <option key={p} value={p}>
                                {p.toFixed(1)}
                              </option>
                            ))}
                          </select>
                        </div>
                      )}

                      <div className="text-right mr-1">
                        <span className="text-sm font-bold text-emerald-600 block">
                          +{rec.cgpaImpact.toFixed(2)} CGPA
                        </span>
                        <span
                          className={`inline-block px-1.5 py-0.5 rounded text-[10px] font-medium ${
                            rec.difficultyScore <= 2
                              ? 'bg-emerald-50 text-emerald-600'
                              : rec.difficultyScore <= 3
                              ? 'bg-amber-50 text-amber-600'
                              : 'bg-red-50 text-red-600'
                          }`}
                        >
                          {rec.difficultyScore <= 2 ? '容易' : rec.difficultyScore <= 3 ? '中等' : '较难'}
                        </span>
                      </div>

                      {gradeObj && (
                        <button
                          type="button"
                          onClick={() => handleToggleSendToFuture(gradeObj)}
                          className={`group px-3 py-1.5 rounded-lg text-xs font-medium transition-colors ${
                            existingFuture
                              ? 'bg-primary-600 text-white hover:bg-gray-200 hover:text-gray-700'
                              : 'bg-primary-50 text-primary-700 hover:bg-primary-100'
                          }`}
                        >
                          {existingFuture ? (
                            <>
                              <span className="group-hover:hidden">✓ 已选入规划</span>
                              <span className="hidden group-hover:inline">取消选中</span>
                            </>
                          ) : (
                            '+ 加入未来规划'
                          )}
                        </button>
                      )}

                      <button
                        type="button"
                        onClick={() => setExcludedIds((prev) => [...prev, rec.courseId])}
                        className="px-2 py-1.5 rounded-lg text-[11px] text-gray-400 hover:text-gray-600 hover:bg-gray-100"
                        title="排除此课程（不考虑重修）"
                      >
                        排除
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* 转专业/转学分课程：可选放弃仅转学分、改为重修拿正式绩点 */}
      {transferRetakeCandidates.length > 0 && (
        <div className="rounded-2xl bg-white border border-violet-200 shadow-sm overflow-hidden">
          <div className="px-5 py-4 border-b border-violet-100 bg-violet-50/40">
            <h3 className="text-sm font-semibold text-violet-950">
              已转学分 / 免修课程（可选重修拿正式绩点）
            </h3>
            <p className="text-xs text-violet-700/80 mt-0.5">
              这类课程当前不计入 CGPA 分母；如果选择重修并取得高分，将作为新增计绩点学分拉高 CGPA
            </p>
          </div>

          <div className="divide-y divide-gray-100">
            {transferRetakeCandidates.map((g) => {
              const existingFuture = findExistingFutureRetake(g.id, g.courseCode, g.courseName);
              const isChecked = selectedRetakes[g.id] !== undefined;
              const simGP = selectedRetakes[g.id] ?? 4.0;
              return (
                <div key={g.id} className="px-5 py-3 flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-3 min-w-0">
                    <input
                      type="checkbox"
                      checked={isChecked}
                      onChange={() => toggleSelectForSim(g.id, 4.0)}
                      className="w-4 h-4 rounded text-violet-600 focus:ring-violet-500 cursor-pointer"
                    />
                    <div className="min-w-0">
                      <p className="text-sm font-medium text-gray-900">
                        {g.courseName}
                        {g.courseCode && (
                          <span className="ml-2 text-[11px] font-mono text-gray-400">
                            {g.courseCode}
                          </span>
                        )}
                      </p>
                      <p className="text-xs text-gray-500">
                        {g.credits} 学分 · 当前状态：
                        <span className="text-violet-700 font-medium">
                          {g.gradeStatus === 'credit_transfer'
                            ? `转学分 (${g.rawGradeText || 'CT'})`
                            : g.gradeStatus === 'exempt'
                            ? `免修 (${g.rawGradeText || 'EX'})`
                            : `Pass (${g.rawGradeText || 'P'})`}
                        </span>
                      </p>
                    </div>
                  </div>

                  <div className="flex items-center gap-2">
                    {isChecked && (
                      <select
                        value={simGP}
                        onChange={(e) =>
                          setSelectedRetakes((prev) => ({
                            ...prev,
                            [g.id]: parseFloat(e.target.value),
                          }))
                        }
                        className="px-2 py-1 rounded-lg bg-white border border-violet-200 text-violet-700 font-semibold text-xs"
                      >
                        {ALL_GRADE_POINTS.map((p) => (
                          <option key={p} value={p}>
                            拿 {p.toFixed(1)}
                          </option>
                        ))}
                      </select>
                    )}
                    <button
                      type="button"
                      onClick={() => handleToggleSendToFuture(g)}
                      className={`group px-3 py-1.5 rounded-lg text-xs font-medium transition-colors ${
                        existingFuture
                          ? 'bg-violet-600 text-white hover:bg-gray-200 hover:text-gray-700'
                          : 'bg-violet-50 text-violet-700 hover:bg-violet-100'
                      }`}
                    >
                      {existingFuture ? (
                        <>
                          <span className="group-hover:hidden">✓ 已选重修</span>
                          <span className="hidden group-hover:inline">取消选中</span>
                        </>
                      ) : (
                        '+ 转学分重修'
                      )}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
