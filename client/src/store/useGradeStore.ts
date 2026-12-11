import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { v4 as uuidv4 } from 'uuid';
import type {
  AcSyncState,
  CGPAResult,
  FutureCourse,
  FutureCourseSource,
  Grade,
  LetterGrade,
  StudyPlan,
} from '../types/grade';
import {
  GRADE_POINT_MAP,
  isGradeCountedInCGPA,
  isPassFailCourse,
  normalizeCourseCode,
  normalizeLetterGrade,
  normalizeSemesterCode,
} from '../types/grade';
import { calculateCGPA } from '../utils/cgpaCalculator';
import {
  buildBestGradeByCode,
  getLatestGradedSemester,
} from '../utils/courseReconciliation';

export interface AcSyncPayload {
  grades?: Grade[];
  replaceAllGrades?: boolean;
  currentSemesterCourses?: {
    courseCode: string;
    courseName: string;
    credits: number;
  }[];
  syncCurrentSemester?: boolean;
  currentSemester?: string;
  currentSemesterLabel?: string;
  availableSemesters?: { value: string; label: string }[];
  syncedFrom: 'grade-entry' | 'future-planning';
}

export interface AcSyncApplySummary {
  gradesCount: number;
  currentAddedCount: number;
  currentSkippedCount: number;
  retakeCount: number;
  replacedOldCurrentCount: number;
}

const DEFAULT_AC_SYNC: AcSyncState = {
  gradesSynced: false,
  currentSemesterSynced: false,
};

function makeGradeDedupKey(g: Pick<Grade, 'courseCode' | 'courseName' | 'semester'>): string {
  const courseKey =
    normalizeCourseCode(g.courseCode) || g.courseName.trim().toLowerCase();
  const semKey = normalizeSemesterCode(g.semester) || (g.semester || '').trim().toLowerCase();
  return `${courseKey}::${semKey}`;
}

function makeFutureDedupKey(c: Pick<FutureCourse, 'courseCode' | 'courseName'>): string {
  return normalizeCourseCode(c.courseCode) || c.courseName.trim().toLowerCase();
}

interface GradeState {
  // 成绩数据
  grades: Grade[];
  cgpaResult: CGPAResult | null;

  // 规划数据
  targetCGPA: number;
  futureCourses: FutureCourse[];

  // 培养方案（Study Plan）
  studyPlan: StudyPlan | null;

  // 教务同步元数据（持久化）
  acSync: AcSyncState;
  // 用户明确点击“保留/忽略”的对账提示 ID（成绩变动时自动重置）
  dismissedReconcileIds: string[];

  // 本次会话是否已在任意页面完成教务登录抓取（不持久化，刷新后重置）
  hasSyncedInSession: boolean;

  // Actions - Grades
  addGrade: (grade: Grade) => void;
  addGrades: (grades: Grade[], options?: { replace?: boolean }) => void;
  updateGrade: (id: string, updates: Partial<Grade>) => void;
  removeGrade: (id: string) => void;
  clearAllGrades: () => void;

  // Actions - Future Planning
  setTargetCGPA: (cgpa: number) => void;
  addFutureCourse: (course: FutureCourse) => void;
  addFutureCourses: (
    courses: FutureCourse[],
    options?: { replaceSource?: FutureCourseSource }
  ) => { added: FutureCourse[]; skipped: number };
  updateFutureCourse: (id: string, updates: Partial<FutureCourse>) => void;
  setFutureCoursesExcluded: (ids: string[], excluded: boolean) => void;
  removeFutureCourse: (id: string) => void;
  removeFutureCourses: (ids: string[]) => void;
  restoreFutureCourses: (courses: FutureCourse[]) => void;
  clearFutureCourses: () => void;

  // Actions - Study Plan
  setStudyPlan: (plan: StudyPlan | null) => void;
  mergeStudyPlan: (incoming: StudyPlan, mode: 'replace' | 'merge') => void;
  setStudyPlanEquivalency: (planCourseId: string, gradeId: string | null) => void;
  clearStudyPlan: () => void;

  // Actions - Backup & Restore
  exportBackupData: () => string;
  importBackupData: (rawJson: string) => { gradesCount: number; futureCount: number; hasStudyPlan: boolean };

  // Actions - Sync & Reconciliation
  applyAcSync: (payload: AcSyncPayload) => AcSyncApplySummary;
  setHasSyncedInSession: (synced: boolean) => void;
  dismissReconcileIds: (ids: string[]) => void;
  clearDismissedReconcileIds: () => void;

  recalculateCGPA: () => void;
}

export const useGradeStore = create<GradeState>()(
  persist(
    (set, get) => ({
      grades: [],
      cgpaResult: null,
      targetCGPA: 3.5,
      futureCourses: [],
      studyPlan: null,
      acSync: DEFAULT_AC_SYNC,
      dismissedReconcileIds: [],
      hasSyncedInSession: false,

      addGrade: (grade) => {
        set((state) => ({
          grades: [...state.grades, grade],
          dismissedReconcileIds: [],
        }));
        get().recalculateCGPA();
      },

      addGrades: (newGrades, options) => {
        if (options?.replace) {
          set({
            grades: newGrades,
            dismissedReconcileIds: [],
          });
          get().recalculateCGPA();
          return;
        }

        set((state) => {
          const merged = [...state.grades];
          const indexByKey = new Map<string, number>();
          merged.forEach((g, idx) => indexByKey.set(makeGradeDedupKey(g), idx));

          for (const incoming of newGrades) {
            const key = makeGradeDedupKey(incoming);
            const existingIdx = indexByKey.get(key);
            if (existingIdx !== undefined) {
              // 同课程同学期：原地更新，避免重复堆积
              merged[existingIdx] = {
                ...merged[existingIdx],
                ...incoming,
                id: merged[existingIdx].id,
              };
            } else {
              indexByKey.set(key, merged.length);
              merged.push(incoming);
            }
          }

          return {
            grades: merged,
            dismissedReconcileIds: [],
          };
        });
        get().recalculateCGPA();
      },

      updateGrade: (id, updates) => {
        set((state) => ({
          grades: state.grades.map((g) =>
            g.id === id ? { ...g, ...updates } : g
          ),
        }));
        get().recalculateCGPA();
      },

      removeGrade: (id) => {
        set((state) => ({
          grades: state.grades.filter((g) => g.id !== id),
        }));
        get().recalculateCGPA();
      },

      clearAllGrades: () => {
        set({
          grades: [],
          cgpaResult: null,
          dismissedReconcileIds: [],
          acSync: DEFAULT_AC_SYNC,
          hasSyncedInSession: false,
        });
      },

      setTargetCGPA: (cgpa) => {
        set({ targetCGPA: cgpa });
      },

      addFutureCourse: (course) => {
        const { grades } = get();
        const baseline = course.baselineSemester ?? getLatestGradedSemester(grades);
        const enriched: FutureCourse = {
          ...course,
          source: course.source || 'manual',
          semester: course.semester ? normalizeSemesterCode(course.semester) || course.semester : undefined,
          baselineSemester: baseline || undefined,
          addedAt: course.addedAt ?? Date.now(),
        };
        set((state) => ({ futureCourses: [...state.futureCourses, enriched] }));
      },

      addFutureCourses: (courses, options) => {
        const { futureCourses, grades } = get();
        const baseline = getLatestGradedSemester(grades);

        const baseList = options?.replaceSource
          ? futureCourses.filter((c) => c.source !== options.replaceSource)
          : [...futureCourses];

        const indexByKey = new Map<string, number>();
        baseList.forEach((c, idx) => indexByKey.set(makeFutureDedupKey(c), idx));

        const toAdd: FutureCourse[] = [];
        const reactivated: FutureCourse[] = [];
        let skipped = 0;

        for (const c of courses) {
          const key = makeFutureDedupKey(c);
          const existingIdx = indexByKey.get(key);
          if (existingIdx !== undefined) {
            const existing = baseList[existingIdx];
            // 如果列表中已存在但处于「取消选中」状态，直接重新勾选启用，不重复插入
            if (existing?.excluded) {
              const updated: FutureCourse = {
                ...existing,
                excluded: false,
                semester:
                  existing.semester ||
                  (c.semester ? normalizeSemesterCode(c.semester) || c.semester : undefined),
                ...(c.isRetake
                  ? {
                      isRetake: true,
                      isTransferRetake: c.isTransferRetake,
                      originalGradeId: c.originalGradeId ?? existing.originalGradeId,
                      originalGradeSnapshot:
                        c.originalGradeSnapshot ?? existing.originalGradeSnapshot,
                    }
                  : {}),
              };
              baseList[existingIdx] = updated;
              reactivated.push(updated);
            } else {
              skipped++;
            }
            continue;
          }

          const enriched: FutureCourse = {
            ...c,
            excluded: false,
            source: c.source || 'manual',
            semester: c.semester ? normalizeSemesterCode(c.semester) || c.semester : undefined,
            baselineSemester: c.baselineSemester ?? (baseline || undefined),
            addedAt: c.addedAt ?? Date.now(),
          };
          indexByKey.set(key, baseList.length + toAdd.length);
          toAdd.push(enriched);
        }

        if (options?.replaceSource || toAdd.length > 0 || reactivated.length > 0) {
          set({ futureCourses: [...baseList, ...toAdd] });
        }
        return { added: [...reactivated, ...toAdd], skipped };
      },

      updateFutureCourse: (id, updates) => {
        set((state) => ({
          futureCourses: state.futureCourses.map((c) =>
            c.id === id
              ? {
                  ...c,
                  ...updates,
                  semester:
                    updates.semester !== undefined
                      ? normalizeSemesterCode(updates.semester) || updates.semester || undefined
                      : c.semester,
                }
              : c
          ),
        }));
      },

      setFutureCoursesExcluded: (ids, excluded) => {
        if (ids.length === 0) return;
        const idSet = new Set(ids);
        set((state) => ({
          futureCourses: state.futureCourses.map((c) =>
            idSet.has(c.id) ? { ...c, excluded } : c
          ),
        }));
      },

      removeFutureCourse: (id) => {
        set((state) => ({
          futureCourses: state.futureCourses.filter((c) => c.id !== id),
          dismissedReconcileIds: state.dismissedReconcileIds.filter((d) => d !== id),
        }));
      },

      removeFutureCourses: (ids) => {
        const idSet = new Set(ids);
        set((state) => ({
          futureCourses: state.futureCourses.filter((c) => !idSet.has(c.id)),
          dismissedReconcileIds: state.dismissedReconcileIds.filter((d) => !idSet.has(d)),
        }));
      },

      restoreFutureCourses: (courses) => {
        if (courses.length === 0) return;
        set((state) => {
          const existingIds = new Set(state.futureCourses.map((c) => c.id));
          const toRestore = courses.filter((c) => !existingIds.has(c.id));
          return {
            futureCourses: [...state.futureCourses, ...toRestore],
          };
        });
      },

      clearFutureCourses: () => {
        set({ futureCourses: [], dismissedReconcileIds: [] });
      },

      setStudyPlan: (plan) => {
        set({ studyPlan: plan });
      },

      mergeStudyPlan: (incoming, mode) => {
        const current = get().studyPlan;
        if (mode === 'replace' || !current) {
          set({ studyPlan: incoming });
          return;
        }

        // 按 semesterCode / label 合并学期（支持用户逐个学期导入追加）
        const semMap = new Map(
          current.semesters.map((s) => [s.semesterCode || s.label, { ...s, courses: [...s.courses], electiveGroups: [...s.electiveGroups] }])
        );

        for (const incSem of incoming.semesters) {
          const key = incSem.semesterCode || incSem.label;
          const existing = semMap.get(key);
          if (!existing) {
            semMap.set(key, incSem);
          } else {
            // 同一个学期：按新导入的内容合并去重
            const existingKeys = new Set(
              existing.courses.map(
                (c) => normalizeCourseCode(c.courseCode) || c.courseName.toLowerCase()
              )
            );
            for (const c of incSem.courses) {
              const ck = normalizeCourseCode(c.courseCode) || c.courseName.toLowerCase();
              if (!existingKeys.has(ck) || c.kind === 'gen-elective') {
                existingKeys.add(ck);
                existing.courses.push(c);
              }
            }
            const existingEgIds = new Set(existing.electiveGroups.map((g) => g.id));
            for (const g of incSem.electiveGroups) {
              if (!existingEgIds.has(g.id)) {
                existing.electiveGroups.push(g);
              }
            }
            if (incSem.totalCredits) existing.totalCredits = incSem.totalCredits;
          }
        }

        const mergedSemesters = Array.from(semMap.values()).sort((a, b) => {
          if (a.semesterCode && b.semesterCode) {
            return a.semesterCode.localeCompare(b.semesterCode);
          }
          if (a.semesterCode) return -1;
          if (b.semesterCode) return 1;
          return 0;
        });

        set({
          studyPlan: {
            ...current,
            intake: current.intake || incoming.intake,
            program: current.program || incoming.program,
            importedAt: Date.now(),
            semesters: mergedSemesters,
          },
        });
      },

      setStudyPlanEquivalency: (planCourseId, gradeId) => {
        set((state) => {
          if (!state.studyPlan) return state;
          const nextEq = { ...(state.studyPlan.equivalencies || {}) };
          if (gradeId) nextEq[planCourseId] = gradeId;
          else delete nextEq[planCourseId];
          return {
            studyPlan: {
              ...state.studyPlan,
              equivalencies: nextEq,
            },
          };
        });
      },

      clearStudyPlan: () => {
        set({ studyPlan: null });
      },

      exportBackupData: () => {
        const { grades, targetCGPA, futureCourses, studyPlan, acSync } = get();
        return JSON.stringify(
          {
            app: 'GPACalc-XMUM',
            backupVersion: 2,
            exportedAt: new Date().toISOString(),
            data: {
              grades,
              targetCGPA,
              futureCourses,
              studyPlan,
              acSync,
            },
          },
          null,
          2
        );
      },

      importBackupData: (rawJson) => {
        const parsed = JSON.parse(rawJson);
        const payload = parsed?.data && typeof parsed.data === 'object' ? parsed.data : parsed;
        if (!payload || typeof payload !== 'object') {
          throw new Error('备份文件格式无效');
        }
        const grades: Grade[] = Array.isArray(payload.grades) ? payload.grades : [];
        const futureCourses: FutureCourse[] = Array.isArray(payload.futureCourses)
          ? payload.futureCourses
          : [];
        const studyPlan: StudyPlan | null =
          payload.studyPlan && Array.isArray(payload.studyPlan.semesters)
            ? payload.studyPlan
            : null;
        const targetCGPA =
          typeof payload.targetCGPA === 'number' && !Number.isNaN(payload.targetCGPA)
            ? payload.targetCGPA
            : get().targetCGPA;
        const acSync: AcSyncState = payload.acSync || DEFAULT_AC_SYNC;

        set({
          grades,
          cgpaResult: grades.length > 0 ? calculateCGPA(grades) : null,
          targetCGPA,
          futureCourses,
          studyPlan,
          acSync,
          dismissedReconcileIds: [],
        });

        return {
          gradesCount: grades.length,
          futureCount: futureCourses.length,
          hasStudyPlan: Boolean(studyPlan),
        };
      },

      applyAcSync: (payload) => {
        const stateBefore = get();
        let gradesCount = 0;

        // 1) 更新成绩
        if (payload.grades && payload.grades.length > 0) {
          get().addGrades(payload.grades, { replace: payload.replaceAllGrades });
          gradesCount = payload.grades.length;
        }

        const latestGrades = get().grades;
        const baselineSem = getLatestGradedSemester(latestGrades);
        const bestGradeByCode = buildBestGradeByCode(latestGrades);
        const normCurrentSem = normalizeSemesterCode(payload.currentSemester);

        let currentAddedCount = 0;
        let currentSkippedCount = 0;
        let retakeCount = 0;
        let replacedOldCurrentCount = 0;

        // 2) 若本次同步包含本学期课程：自动替换旧的 ac-current 课程（根治跨学期叠加冲突）
        if (payload.syncCurrentSemester && payload.currentSemesterCourses) {
          const prevAcCourses = get().futureCourses.filter((c) => c.source === 'ac-current');
          replacedOldCurrentCount = prevAcCourses.length;

          const incomingFuture: FutureCourse[] = payload.currentSemesterCourses.map((c) => {
            const normCode = normalizeCourseCode(c.courseCode);
            const orig = normCode ? bestGradeByCode.get(normCode) : undefined;
            const passFail = isPassFailCourse({
              courseName: c.courseName,
              courseCode: c.courseCode,
            });
            return {
              id: uuidv4(),
              courseName: c.courseName,
              credits: c.credits,
              courseCode: c.courseCode,
              estimatedDifficulty: 'medium' as const,
              source: 'ac-current' as const,
              semester: normCurrentSem || undefined,
              baselineSemester: baselineSem || undefined,
              addedAt: Date.now(),
              ...(passFail ? { isPassFail: true } : {}),
              ...(orig && !passFail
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
            };
          });

          const { added, skipped } = get().addFutureCourses(incomingFuture, {
            replaceSource: 'ac-current',
          });
          currentAddedCount = added.length;
          currentSkippedCount = skipped;
          retakeCount = added.filter((c) => c.isRetake).length;
        }

        // 3) 更新教务同步状态 & 标记当前会话已同步（隐藏另一页面的重复登录入口）
        set({
          acSync: {
            gradesSynced:
              (payload.grades && payload.grades.length > 0) || stateBefore.acSync.gradesSynced,
            currentSemesterSynced:
              Boolean(payload.syncCurrentSemester && payload.currentSemesterCourses && payload.currentSemesterCourses.length > 0) ||
              stateBefore.acSync.currentSemesterSynced,
            currentSemester: normCurrentSem || stateBefore.acSync.currentSemester,
            currentSemesterLabel:
              payload.currentSemesterLabel || stateBefore.acSync.currentSemesterLabel,
            availableSemesters:
              payload.availableSemesters && payload.availableSemesters.length > 0
                ? payload.availableSemesters
                : stateBefore.acSync.availableSemesters,
            lastSyncedAt: Date.now(),
            lastSyncedFrom: payload.syncedFrom,
          },
          hasSyncedInSession: true,
        });

        return {
          gradesCount,
          currentAddedCount,
          currentSkippedCount,
          retakeCount,
          replacedOldCurrentCount,
        };
      },

      setHasSyncedInSession: (synced) => {
        set({ hasSyncedInSession: synced });
      },

      dismissReconcileIds: (ids) => {
        set((state) => ({
          dismissedReconcileIds: Array.from(
            new Set([...state.dismissedReconcileIds, ...ids])
          ),
        }));
      },

      clearDismissedReconcileIds: () => {
        set({ dismissedReconcileIds: [] });
      },

      recalculateCGPA: () => {
        const { grades } = get();
        const result = calculateCGPA(grades);
        set({ cgpaResult: result });
      },
    }),
    {
      name: 'cgpa-calculator-storage',
      version: 2,
      // hasSyncedInSession 不持久化：同一次浏览会话内跨页隐藏重复登录入口；新开页面/下学期可再次同步
      partialize: (state) => ({
        grades: state.grades,
        cgpaResult: state.cgpaResult,
        targetCGPA: state.targetCGPA,
        futureCourses: state.futureCourses,
        studyPlan: state.studyPlan,
        acSync: state.acSync,
        dismissedReconcileIds: state.dismissedReconcileIds,
      }),
      migrate: (persisted: unknown, version: number) => {
        const state = (persisted ?? {}) as Partial<GradeState>;
        if (version < 1) {
          if (Array.isArray(state.grades)) {
            const migrated = state.grades.map((g) => {
              const letter: LetterGrade = normalizeLetterGrade(
                g.letterGrade as unknown as string
              );
              return {
                ...g,
                letterGrade: letter,
                gradePoint: GRADE_POINT_MAP[letter],
              };
            });
            const changed = migrated.some(
              (m, i) =>
                state.grades![i].letterGrade !== m.letterGrade ||
                state.grades![i].gradePoint !== m.gradePoint
            );
            state.grades = migrated;
            if (changed) {
              state.cgpaResult = calculateCGPA(migrated);
            }
          } else {
            state.cgpaResult = null;
          }
        }
        if (version < 2) {
          // v1 → v2: 补全 futureCourses 的 source 默认值、新增 studyPlan / acSync / dismissedReconcileIds
          if (Array.isArray(state.futureCourses)) {
            state.futureCourses = state.futureCourses.map((c) => ({
              ...c,
              source: c.source || (c.courseCode ? 'ac-current' : 'manual'),
            }));
          }
          if (state.studyPlan === undefined) state.studyPlan = null;
          if (!state.acSync) state.acSync = DEFAULT_AC_SYNC;
          if (!Array.isArray(state.dismissedReconcileIds)) {
            state.dismissedReconcileIds = [];
          }
        }
        return state as GradeState;
      },
    }
  )
);
