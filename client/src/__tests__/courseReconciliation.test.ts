// @vitest-environment jsdom
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.hoisted(() => {
  const mem = new Map<string, string>();
  const mockStorage: Storage = {
    get length() {
      return mem.size;
    },
    clear: () => mem.clear(),
    getItem: (k: string) => mem.get(k) ?? null,
    key: (i: number) => Array.from(mem.keys())[i] ?? null,
    removeItem: (k: string) => {
      mem.delete(k);
    },
    setItem: (k: string, v: string) => {
      mem.set(k, String(v));
    },
  };
  Object.defineProperty(globalThis, 'localStorage', {
    value: mockStorage,
    configurable: true,
    writable: true,
  });
});

import type { FutureCourse, Grade, StudyPlan } from '../types/grade';
import {
  compareSemesters,
  expandCourseCodes,
  formatSemesterLabel,
  isGradeCompletedForPlan,
  isPassFailCourse,
  normalizeCourseCode,
  normalizeSemesterCode,
} from '../types/grade';
import {
  evaluateStudyPlan,
  reconcileFutureCourses,
  suggestTargetSemesterForDeferred,
} from '../utils/courseReconciliation';
import { useGradeStore } from '../store/useGradeStore';

describe('Normalization helpers', () => {
  it('normalizes XMUM course codes and expands slash alternatives', () => {
    expect(normalizeCourseCode('CST 401*')).toBe('CST401');
    expect(normalizeCourseCode('  bsc 106 ')).toBe('BSC106');
    expect(expandCourseCodes('MPU1.1-I / MPU3182')).toEqual(['MPU1.1-I', 'MPU3182']);
  });

  it('normalizes and compares XMUM semester codes', () => {
    expect(normalizeSemesterCode('SEMESTER 3 (18 WEEKS) - 2704')).toBe('202704');
    expect(normalizeSemesterCode('SEMESTER 2 (6 WEEKS) -2502')).toBe('202502');
    expect(normalizeSemesterCode('2026/09')).toBe('202609');
    expect(formatSemesterLabel('2704')).toBe('2027/04');
    expect(compareSemesters('202704', '202609')).toBeGreaterThan(0);
  });
});

describe('reconcileFutureCourses', () => {
  it('detects manually typed abbreviations (Thesis, SE, ARM) against newly graded courses', () => {
    const grades: Grade[] = [
      {
        id: 'g1',
        courseCode: 'CST404',
        courseName: 'Thesis',
        credits: 6,
        letterGrade: 'A',
        gradePoint: 4.0,
        semester: '2027/04',
      },
      {
        id: 'g2',
        courseCode: 'CST401',
        courseName: 'Software Engineering',
        credits: 4,
        letterGrade: 'A-',
        gradePoint: 3.7,
        semester: '2027/04',
      },
      {
        id: 'g3',
        courseCode: 'CST402',
        courseName: 'ARM Assembly Language',
        credits: 3,
        letterGrade: 'B+',
        gradePoint: 3.3,
        semester: '2027/04',
      },
    ];

    const futureCourses: FutureCourse[] = [
      { id: 'f1', courseName: 'Thesis', credits: 6, source: 'manual' },
      { id: 'f2', courseName: 'SE', credits: 4, source: 'manual' },
      { id: 'f3', courseName: 'ARM', credits: 3, source: 'manual' },
    ];

    const items = reconcileFutureCourses({ futureCourses, grades });
    expect(items).toHaveLength(3);
    expect(items.every((it) => it.kind === 'fuzzy_completed')).toBe(true);
    expect(items.every((it) => it.defaultSelected)).toBe(true);
  });

  it('protects active retake courses and only flags them once a newer semester grade arrives', () => {
    const oldGrade: Grade = {
      id: 'g-old',
      courseCode: 'CST 204',
      courseName: 'Data Structures',
      credits: 4,
      letterGrade: 'C',
      gradePoint: 2.0,
      semester: '2024/09',
    };

    const activeRetake: FutureCourse = {
      id: 'f-retake',
      courseCode: 'CST204',
      courseName: 'Data Structures',
      credits: 4,
      isRetake: true,
      originalGradeId: 'g-old',
      semester: '202609',
      source: 'ac-current',
      originalGradeSnapshot: {
        gradePoint: 2.0,
        letterGrade: 'C',
        semester: '202409',
      },
    };

    // Before retake grade arrives -> MUST NOT be flagged
    expect(
      reconcileFutureCourses({ futureCourses: [activeRetake], grades: [oldGrade] })
    ).toHaveLength(0);

    // After newer retake grade arrives in 2026/09 -> MUST be flagged as exact_completed
    const retakeResultGrade: Grade = {
      id: 'g-new',
      courseCode: 'CST204',
      courseName: 'Data Structures',
      credits: 4,
      letterGrade: 'A',
      gradePoint: 4.0,
      semester: '2026/09',
      isRetake: true,
    };

    const items = reconcileFutureCourses({
      futureCourses: [activeRetake],
      grades: [oldGrade, retakeResultGrade],
    });
    expect(items).toHaveLength(1);
    expect(items[0].kind).toBe('exact_completed');
  });
});

describe('evaluateStudyPlan', () => {
  it('handles completed courses, N-out-of-M elective satisfaction, and Gen. Elective credit pool', () => {
    const plan: StudyPlan = {
      id: 'p1',
      name: 'Sample Program Plan',
      intake: '2024/09',
      importedAt: Date.now(),
      semesters: [
        {
          id: 's1',
          semesterCode: '202402',
          label: 'Year 1 · Sem 2',
          electiveGroups: [],
          courses: [
            {
              id: 'c-ge',
              courseName: 'Select From Table 1b',
              courseCode: 'Gxxxx',
              normalizedCodes: [],
              credits: 6,
              kind: 'gen-elective',
            },
          ],
        },
        {
          id: 's2',
          semesterCode: '202704',
          label: 'Year 4 · Sem 3',
          electiveGroups: [
            {
              id: 'eg1',
              ruleText: 'Student to choose 2 out of 3 courses (7 credits)',
              pickCount: 2,
              targetCredits: 7,
            },
          ],
          courses: [
            {
              id: 'c-thesis',
              courseName: 'Thesis',
              courseCode: 'CST 404',
              normalizedCodes: ['CST404'],
              credits: 6,
              kind: 'required',
            },
            {
              id: 'c-se',
              courseName: 'Software Engineering',
              courseCode: 'CST 401',
              normalizedCodes: ['CST401'],
              credits: 4,
              kind: 'elective',
              electiveGroupId: 'eg1',
            },
            {
              id: 'c-arm',
              courseName: 'ARM Assembly Language',
              courseCode: 'CST 402',
              normalizedCodes: ['CST402'],
              credits: 3,
              kind: 'elective',
              electiveGroupId: 'eg1',
            },
            {
              id: 'c-db',
              courseName: 'Principles of Database System',
              courseCode: 'CST 403',
              normalizedCodes: ['CST403'],
              credits: 4,
              kind: 'elective',
              electiveGroupId: 'eg1',
            },
          ],
        },
      ],
    };

    const grades: Grade[] = [
      // Two Gen. Electives totaling 4 credits (leaves 2 cr remaining out of 6)
      {
        id: 'g-ge1',
        courseCode: 'GEN101',
        courseName: 'World History',
        credits: 4,
        letterGrade: 'A',
        gradePoint: 4.0,
        semester: '2024/02',
      },
      // Two electives from the 3-choose-2 group completed!
      {
        id: 'g-se',
        courseCode: 'CST401',
        courseName: 'Software Engineering',
        credits: 4,
        letterGrade: 'A',
        gradePoint: 4.0,
        semester: '2027/04',
      },
      {
        id: 'g-arm',
        courseCode: 'CST402',
        courseName: 'ARM Assembly Language',
        credits: 3,
        letterGrade: 'A-',
        gradePoint: 3.7,
        semester: '2027/04',
      },
    ];

    const res = evaluateStudyPlan({ studyPlan: plan, grades, futureCourses: [] });
    expect(res.semesters[0].courses[0].remainingGenCredits).toBe(2);
    expect(res.semesters[0].remainingCredits).toBe(2);

    const sem2 = res.semesters[1];
    const dbCourse = sem2.courses.find((c) => c.course.id === 'c-db')!;
    expect(dbCourse.status).toBe('elective_satisfied');
    expect(sem2.electiveGroups[0].satisfied).toBe(true);
    expect(sem2.remainingCredits).toBe(6); // Only Thesis remains!
  });

  it('handles Feb short-semester multi-course 5/6/7 credit rollover, in-progress real courses, partial plan protection, and placeholder cleanup', () => {
    const plan: StudyPlan = {
      id: 'p-feb',
      name: 'CST Partial Y1-Y3',
      intake: '2024/09',
      importedAt: Date.now(),
      semesters: [
        {
          id: 's-2402',
          semesterCode: '202402',
          label: 'Year 1 · Sem 2 (2024/02)',
          electiveGroups: [],
          courses: [
            {
              id: 'ge-2402',
              courseName: 'Select From Table 1b',
              courseCode: 'Gxxxx',
              normalizedCodes: [],
              credits: 6,
              kind: 'gen-elective',
            },
          ],
        },
        {
          id: 's-2502',
          semesterCode: '202502',
          label: 'Year 2 · Sem 2 (2025/02)',
          electiveGroups: [],
          courses: [
            {
              id: 'ge-2502',
              courseName: 'Select From Table 1b',
              courseCode: 'Gxxxx',
              normalizedCodes: [],
              credits: 6,
              kind: 'gen-elective',
            },
          ],
        },
        {
          id: 's-2602',
          semesterCode: '202602',
          label: 'Year 3 · Sem 2 (2026/02)',
          electiveGroups: [],
          courses: [
            {
              id: 'ge-2602',
              courseName: 'Select From Table 1b',
              courseCode: 'Gxxxx',
              normalizedCodes: [],
              credits: 6,
              kind: 'gen-elective',
            },
          ],
        },
        {
          id: 's-2509',
          semesterCode: '202509',
          label: 'Year 3 · Sem 1 (2025/09)',
          electiveGroups: [],
          courses: [
            {
              id: 'c-301',
              courseName: 'Principles of Computer Composition',
              courseCode: 'CST 301',
              normalizedCodes: ['CST301'],
              credits: 4,
              kind: 'required',
            },
          ],
        },
      ],
    };

    const grades: Grade[] = [
      // Earlier Year 1 major core NOT in this partial plan -> must NOT be counted as Gen. Elective!
      {
        id: 'g-y1-core',
        courseCode: 'CST104',
        courseName: 'Intro to CS',
        credits: 4,
        letterGrade: 'A',
        gradePoint: 4.0,
        semester: '2023/09',
      },
      // 2024/02: 2 real courses totaling 5 credits (2 + 3)
      {
        id: 'g-2402-1',
        courseCode: 'ART101',
        courseName: 'Digital Photography',
        credits: 2,
        letterGrade: 'A',
        gradePoint: 4.0,
        semester: '2024/02',
      },
      {
        id: 'g-2402-2',
        courseCode: 'PSY102',
        courseName: 'Introduction to Psychology',
        credits: 3,
        letterGrade: 'A-',
        gradePoint: 3.7,
        semester: '2024/02',
      },
      // 2025/02: 3 real courses totaling 7 credits (3 + 2 + 2)
      {
        id: 'g-2502-1',
        courseCode: 'BUS105',
        courseName: 'Principles of Marketing',
        credits: 3,
        letterGrade: 'B+',
        gradePoint: 3.3,
        semester: '2025/02',
      },
      {
        id: 'g-2502-2',
        courseCode: 'MUS101',
        courseName: 'Music Appreciation',
        credits: 2,
        letterGrade: 'A',
        gradePoint: 4.0,
        semester: '2025/02',
      },
      {
        id: 'g-2502-3',
        courseCode: 'LAN103',
        courseName: 'Japanese I',
        credits: 2,
        letterGrade: 'A',
        gradePoint: 4.0,
        semester: '2025/02',
      },
    ];

    // 2026/02: user synced 3 real AC courses (7 credits total) while still having an old placeholder!
    const futureCourses: FutureCourse[] = [
      {
        id: 'f-old-ph',
        courseName: '通识选修 #1（2026/02）',
        credits: 3,
        semester: '202602',
        source: 'study-plan',
        isGenElective: true,
      },
      {
        id: 'f-2602-1',
        courseCode: 'HUM201',
        courseName: 'World History',
        credits: 3,
        semester: '202602',
        source: 'ac-current',
      },
      {
        id: 'f-2602-2',
        courseCode: 'FIN101',
        courseName: 'Personal Finance',
        credits: 2,
        semester: '202602',
        source: 'ac-current',
      },
      {
        id: 'f-2602-3',
        courseCode: 'SPT102',
        courseName: 'Badminton',
        credits: 2,
        semester: '202602',
        source: 'ac-current',
      },
    ];

    const evaluated = evaluateStudyPlan({ studyPlan: plan, grades, futureCourses });

    // CST104 (2023/09) was excluded; 5 + 7 = 12 credits completed!
    expect(evaluated.genElectiveSummary.completedCredits).toBe(12);
    expect(evaluated.genElectiveSummary.completedCourses).toHaveLength(5);
    // 2402 (5cr real) + 2502 (7cr real) roll over cleanly -> BOTH completed, 0 remaining!
    expect(evaluated.semesters[0].courses[0].status).toBe('completed');
    expect(evaluated.semesters[0].courses[0].matchedGenGrades).toHaveLength(2);
    expect(evaluated.semesters[1].courses[0].status).toBe('completed');
    expect(evaluated.semesters[1].courses[0].matchedGenGrades).toHaveLength(3);
    // 2602 has real in-progress courses -> status is in_progress, 0 remaining!
    expect(evaluated.semesters[2].courses[0].status).toBe('in_progress');
    expect(evaluated.semesters[2].remainingCredits).toBe(0);

    // Reconciliation flags old placeholder because 2026/02 already has real AC courses!
    const reconciled = reconcileFutureCourses({
      futureCourses,
      grades,
      studyPlan: plan,
    });
    expect(reconciled.some((r) => r.futureCourse.id === 'f-old-ph')).toBe(true);
  });
});

describe('useGradeStore sync & deduplication', () => {
  beforeEach(() => {
    useGradeStore.setState({
      grades: [],
      cgpaResult: null,
      futureCourses: [],
      studyPlan: null,
      hasSyncedInSession: false,
      dismissedReconcileIds: [],
    });
  });

  it('deduplicates grades on upsert and replaces stale ac-current courses on sync', () => {
    const store = useGradeStore.getState();

    // Old semester AC course + manual course
    store.addFutureCourse({
      id: 'old-ac',
      courseCode: 'CST301',
      courseName: 'Computer Composition',
      credits: 4,
      source: 'ac-current',
      semester: '202509',
    });
    store.addFutureCourse({
      id: 'manual-1',
      courseName: 'Thesis',
      credits: 6,
      source: 'manual',
    });

    const summary = store.applyAcSync({
      grades: [
        {
          id: 'g1',
          courseCode: 'CST301',
          courseName: 'Computer Composition',
          credits: 4,
          letterGrade: 'A',
          gradePoint: 4.0,
          semester: '2025/09',
        },
      ],
      replaceAllGrades: true,
      currentSemesterCourses: [
        { courseCode: 'CST306', courseName: 'Operating Systems', credits: 4 },
      ],
      syncCurrentSemester: true,
      currentSemester: '202604',
      currentSemesterLabel: '2026/04',
      syncedFrom: 'grade-entry',
    });

    const after = useGradeStore.getState();
    expect(after.hasSyncedInSession).toBe(true);
    expect(summary.replacedOldCurrentCount).toBe(1);
    expect(after.futureCourses.some((c) => c.courseCode === 'CST301')).toBe(false);
    expect(after.futureCourses.some((c) => c.courseCode === 'CST306')).toBe(true);
    expect(after.futureCourses.some((c) => c.id === 'manual-1')).toBe(true);

    // Re-adding same grade with different spacing in code upserts instead of duplicating
    after.addGrades([
      {
        id: 'g1-dup',
        courseCode: 'CST 301',
        courseName: 'Computer Composition',
        credits: 4,
        letterGrade: 'A',
        gradePoint: 4.0,
        semester: '202509',
      },
    ]);
    expect(useGradeStore.getState().grades).toHaveLength(1);
  });

  it('handles early-taken courses, deferred courses without false expiry, transfer equivalencies, CT retakes, and backup/restore', () => {
    const plan: StudyPlan = {
      id: 'p-adv',
      name: 'CST Transfer Test',
      intake: '2024/09',
      importedAt: Date.now(),
      equivalencies: {
        'c-104': 'g-swe101',
      },
      semesters: [
        {
          id: 's-2309',
          semesterCode: '202309',
          label: 'Year 1 · Sem 1 (2023/09)',
          electiveGroups: [],
          courses: [
            {
              id: 'c-104',
              courseName: 'Intro to CS',
              courseCode: 'CST 104',
              normalizedCodes: ['CST104'],
              classification: 'Major Core',
              credits: 4,
              kind: 'required',
            },
            {
              id: 'c-defer',
              courseName: 'Compiler Principles',
              courseCode: 'CST 302',
              normalizedCodes: ['CST302'],
              classification: 'Major Core',
              credits: 4,
              kind: 'required',
            },
          ],
        },
        {
          id: 's-2704',
          semesterCode: '202704',
          label: 'Year 4 · Sem 3 (2027/04)',
          electiveGroups: [],
          courses: [
            {
              id: 'c-early',
              courseName: 'Software Engineering',
              courseCode: 'CST 401',
              normalizedCodes: ['CST401'],
              classification: 'Major Elective',
              credits: 4,
              kind: 'elective',
            },
          ],
        },
      ],
    };

    const grades: Grade[] = [
      // Transferred old-major course linked to CST 104 as credit_transfer (no GPA)
      {
        id: 'g-swe101',
        courseCode: 'SWE101',
        courseName: 'Software Foundations',
        credits: 4,
        letterGrade: 'A',
        gradePoint: 0,
        gradeStatus: 'credit_transfer',
        rawGradeText: 'CT',
        semester: '2023/09',
      },
      // Old-major untransferred course -> excluded_transfer
      {
        id: 'g-old-excl',
        courseCode: 'FIN101',
        courseName: 'Principles of Finance',
        credits: 3,
        letterGrade: 'C',
        gradePoint: 2.0,
        gradeStatus: 'excluded_transfer',
        semester: '2023/09',
      },
      // Took 2027/04 course EARLY in 2026/04!
      {
        id: 'g-early-401',
        courseCode: 'CST401',
        courseName: 'Software Engineering',
        credits: 4,
        letterGrade: 'A',
        gradePoint: 4.0,
        gradeStatus: 'graded',
        semester: '2026/04',
      },
    ];

    // 1) Deferred course suggested target semester -> moves to upcoming 202704, NOT past 202309!
    const suggestion = suggestTargetSemesterForDeferred({
      planSemesterCode: '202309',
      studyPlan: plan,
      grades,
    });
    expect(suggestion.isDeferred).toBe(true);
    expect(suggestion.targetSemester).toBe('202704');

    const deferredFuture: FutureCourse = {
      id: 'f-defer-302',
      courseCode: 'CST 302',
      courseName: 'Compiler Principles',
      credits: 4,
      semester: suggestion.targetSemester,
      plannedSemester: '202309',
      source: 'study-plan',
      baselineSemester: '202604',
    };

    // Transfer student also opts to RETAKE the credit_transfer course CST 104 for a real grade!
    const ctRetakeFuture: FutureCourse = {
      id: 'f-ct-retake-104',
      courseCode: 'CST 104',
      courseName: 'Intro to CS',
      credits: 4,
      semester: '202704',
      source: 'study-plan',
      isRetake: true,
      isTransferRetake: true,
      originalGradeId: 'g-swe101',
    };

    const evaluated = evaluateStudyPlan({
      studyPlan: plan,
      grades,
      futureCourses: [deferredFuture, ctRetakeFuture],
    });

    // CST 104 matched via equivalency SWE101; FIN101 excluded from unclaimed & gen-elective pool
    const sem2309 = evaluated.semesters[0];
    expect(sem2309.courses[0].status).toBe('completed');
    expect(sem2309.courses[0].isEquivalencyMatch).toBe(true);
    expect(evaluated.unclaimedGrades.some((g) => g.id === 'g-old-excl')).toBe(false);
    expect(evaluated.genElectiveSummary.completedCredits).toBe(0);

    // CST 302 marked as deferred & in_progress
    expect(sem2309.courses[1].status).toBe('in_progress');
    expect(sem2309.courses[1].scheduleVariance).toBe('deferred');

    // CST 401 marked as completed EARLY in 2026/04
    const sem2704 = evaluated.semesters[1];
    expect(sem2704.courses[0].status).toBe('completed');
    expect(sem2704.courses[0].scheduleVariance).toBe('early');
    expect(sem2704.courses[0].actualSemester).toBe('202604');

    // Neither deferred course nor active CT retake should be falsely flagged by reconciliation!
    const reconciled = reconcileFutureCourses({
      futureCourses: [deferredFuture, ctRetakeFuture],
      grades,
      studyPlan: plan,
    });
    expect(reconciled).toHaveLength(0);

    // Backup & Restore roundtrip
    const store = useGradeStore.getState();
    store.addGrades(grades, { replace: true });
    store.setStudyPlan(plan);
    store.addFutureCourses([deferredFuture, ctRetakeFuture]);

    const backupJson = useGradeStore.getState().exportBackupData();
    useGradeStore.getState().clearAllGrades();
    useGradeStore.getState().clearStudyPlan();
    useGradeStore.getState().clearFutureCourses();
    expect(useGradeStore.getState().grades).toHaveLength(0);

    const restored = useGradeStore.getState().importBackupData(backupJson);
    expect(restored.gradesCount).toBe(3);
    expect(restored.futureCount).toBe(2);
    expect(restored.hasStudyPlan).toBe(true);
    expect(useGradeStore.getState().cgpaResult?.cgpa).toBe(4.0);
  });

  it('keeps deselected courses in list without counting in Study Plan and re-activates in place on re-selection', () => {
    const plan: StudyPlan = {
      id: 'p-sel',
      name: 'Selection Toggle Test',
      importedAt: Date.now(),
      semesters: [
        {
          id: 's-2704',
          semesterCode: '202704',
          label: 'Year 4 · Semester 3 (2027/04)',
          electiveGroups: [],
          courses: [
            {
              id: 'c-thesis',
              courseName: 'Thesis',
              courseCode: 'CST 404',
              normalizedCodes: ['CST404'],
              classification: 'Major Core',
              credits: 6,
              kind: 'required',
            },
            {
              id: 'c-se',
              courseName: 'Software Engineering',
              courseCode: 'CST 401',
              normalizedCodes: ['CST401'],
              classification: 'Major Elective',
              credits: 4,
              kind: 'elective',
            },
          ],
        },
      ],
    };

    const store = useGradeStore.getState();
    store.clearAllGrades();
    store.clearFutureCourses();
    store.setStudyPlan(plan);

    store.addFutureCourses([
      {
        id: 'fc-thesis',
        courseName: 'Thesis',
        courseCode: 'CST 404',
        credits: 6,
        semester: '202704',
        source: 'study-plan',
      },
      {
        id: 'fc-se',
        courseName: 'Software Engineering',
        courseCode: 'CST 401',
        credits: 4,
        semester: '202704',
        source: 'study-plan',
      },
    ]);

    // 取消选中 Thesis：保留在列表中，但 Study Plan 不再计入规划中学分
    useGradeStore.getState().setFutureCoursesExcluded(['fc-thesis'], true);
    const listAfterExclude = useGradeStore.getState().futureCourses;
    expect(listAfterExclude).toHaveLength(2);
    expect(listAfterExclude.find((c) => c.id === 'fc-thesis')?.excluded).toBe(true);

    const evalExcluded = evaluateStudyPlan({
      studyPlan: plan,
      grades: [],
      futureCourses: listAfterExclude,
    });
    expect(evalExcluded.inProgressCredits).toBe(4);
    expect(evalExcluded.remainingCredits).toBe(6);
    expect(evalExcluded.semesters[0].courses[0].status).toBe('remaining');
    expect(evalExcluded.semesters[0].courses[1].status).toBe('in_progress');

    // 从 Study Plan 再次选中 Thesis：原地重新激活，不产生重复课程
    const reselect = useGradeStore.getState().addFutureCourses([
      {
        id: 'fc-thesis-new',
        courseName: 'Thesis',
        courseCode: 'CST 404',
        credits: 6,
        semester: '202704',
        source: 'study-plan',
      },
    ]);
    expect(reselect.added).toHaveLength(1);
    expect(reselect.skipped).toBe(0);
    const listAfterReselect = useGradeStore.getState().futureCourses;
    expect(listAfterReselect).toHaveLength(2);
    expect(listAfterReselect.find((c) => c.id === 'fc-thesis')?.excluded).toBe(false);
  });

  it('identifies Pass/Fail courses like Industrial Training and Practicum and excludes them from GPA credits', () => {
    expect(
      isPassFailCourse({
        courseCode: 'CST 400',
        courseName: 'Industrial Training and Practicum',
        classification: 'Ind. Training',
      })
    ).toBe(true);
    expect(
      isPassFailCourse({
        courseCode: 'MPU4.1',
        courseName: 'Community Service',
        classification: 'Compulsory',
      })
    ).toBe(true);
    // Must NOT false-positive on wrapped PDF classification bleed for normal Major Core courses
    expect(
      isPassFailCourse({
        courseCode: 'CST 308',
        courseName: 'Computer Architecture',
        classification: 'Major Core Industrial training',
      })
    ).toBe(false);
    // Explicit override works both ways
    expect(
      isPassFailCourse({
        courseName: 'Industrial Training and Practicum',
        isPassFail: false,
      })
    ).toBe(false);

    // Failed Pass/Fail grade (NP / F) is NOT completed for Study Plan
    expect(
      isGradeCompletedForPlan({ gradeStatus: 'pass_fail', gradePoint: 0, rawGradeText: 'P' })
    ).toBe(true);
    expect(
      isGradeCompletedForPlan({ gradeStatus: 'pass_fail', gradePoint: 0, rawGradeText: 'NP' })
    ).toBe(false);

    const plan: StudyPlan = {
      id: 'p-pf',
      name: 'Pass/Fail Separation Test',
      importedAt: Date.now(),
      semesters: [
        {
          id: 's-2609',
          semesterCode: '202609',
          label: 'Year 4 · Semester 1 (2026/09)',
          electiveGroups: [],
          courses: [
            {
              id: 'c-ind',
              courseName: 'Industrial Training and Practicum',
              courseCode: 'CST 400',
              normalizedCodes: ['CST400'],
              classification: 'Ind. Training',
              credits: 9,
              kind: 'required',
            },
          ],
        },
        {
          id: 's-2704',
          semesterCode: '202704',
          label: 'Year 4 · Semester 3 (2027/04)',
          electiveGroups: [],
          courses: [
            {
              id: 'c-thesis',
              courseName: 'Thesis',
              courseCode: 'CST 404',
              normalizedCodes: ['CST404'],
              classification: 'Major Core',
              credits: 6,
              kind: 'required',
            },
          ],
        },
      ],
    };

    const evaluated = evaluateStudyPlan({
      studyPlan: plan,
      grades: [],
      futureCourses: [],
    });

    // Total remaining = 15 (graduation credits), GPA remaining = 6, Pass/Fail remaining = 9
    expect(evaluated.remainingCredits).toBe(15);
    expect(evaluated.remainingGpaCredits).toBe(6);
    expect(evaluated.remainingPassFailCredits).toBe(9);
  });
});
