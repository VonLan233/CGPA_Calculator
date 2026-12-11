import { describe, it, expect } from 'vitest';
import { FuturePlanningService } from '../services/futurePlanningService.js';
import { RetakePlanningService } from '../services/retakePlanningService.js';
import { calculateCGPA } from '../shared/utils/cgpaCalculator.js';
import type { FutureCourse, Grade } from '../shared/types/grade.js';

describe('Pass/Fail, Credit Transfer & Transfer-Retake CGPA Math', () => {
  const futureSvc = new FuturePlanningService();
  const retakeSvc = new RetakePlanningService();

  it('excludes Pass/Fail, Credit Transfer, Exempt, and Excluded Transfer from CGPA denominator', () => {
    const grades: Grade[] = [
      {
        id: 'g1',
        courseCode: 'CST104',
        courseName: 'Intro to CS',
        credits: 4,
        letterGrade: 'B',
        gradePoint: 3.0,
        gradeStatus: 'graded',
      },
      {
        id: 'g-ct',
        courseCode: 'BSC121',
        courseName: 'Calculus I A',
        credits: 5,
        letterGrade: 'A',
        gradePoint: 0,
        gradeStatus: 'credit_transfer',
        rawGradeText: 'CT',
      },
      {
        id: 'g-pf',
        courseCode: 'MPU4.1',
        courseName: 'Community Service',
        credits: 2,
        letterGrade: 'A',
        gradePoint: 0,
        gradeStatus: 'pass_fail',
        rawGradeText: 'P',
      },
      {
        id: 'g-ex-old',
        courseCode: 'FIN101',
        courseName: 'Old Major Finance',
        credits: 3,
        letterGrade: 'C',
        gradePoint: 2.0,
        gradeStatus: 'excluded_transfer',
      },
    ];

    const res = calculateCGPA(grades);
    expect(res.totalCredits).toBe(4);
    expect(res.cgpa).toBe(3.0);
  });

  it('adds credits to CGPA denominator when retaking a credit_transfer course for a real grade', () => {
    const currentGrades: Grade[] = [
      {
        id: 'g1',
        courseCode: 'CST104',
        courseName: 'Intro to CS',
        credits: 4,
        letterGrade: 'B',
        gradePoint: 3.0,
        gradeStatus: 'graded',
      },
      {
        id: 'g-ct',
        courseCode: 'BSC121',
        courseName: 'Calculus I A',
        credits: 4,
        letterGrade: 'A',
        gradePoint: 0,
        gradeStatus: 'credit_transfer',
        rawGradeText: 'CT',
      },
    ];

    const transferRetake: FutureCourse = {
      id: 'f-ct-retake',
      courseCode: 'BSC121',
      courseName: 'Calculus I A',
      credits: 4,
      isRetake: true,
      isTransferRetake: true,
      originalGradeId: 'g-ct',
    };

    const plan = futureSvc.calculateRequirements({
      currentGrades,
      targetCGPA: 3.5,
      futureCourses: [transferRetake],
    });

    // Current: 4cr * 3.0 = 12pts. Retaking 4cr CT course for 4.0 -> (12 + 16) / (4 + 4) = 28 / 8 = 3.50!
    const sprint = plan.scenarios.find((s) => s.kind === 'sprint')!;
    expect(sprint.resultingCGPA).toBe(3.5);
    expect(plan.isAchievable).toBe(true);
    expect(plan.requiredAverageGPA).toBe(4.0);
  });

  it('deduplicates superseded old grades and computes accurate ΔCGPA in RetakePlanningService', () => {
    const grades: Grade[] = [
      // Old C already superseded by retake A -> must NOT be recommended again!
      {
        id: 'g-old-c',
        courseCode: 'CST204',
        courseName: 'Data Structures',
        credits: 4,
        letterGrade: 'C',
        gradePoint: 2.0,
        semester: '2024/09',
        gradeStatus: 'graded',
      },
      {
        id: 'g-retake-a',
        courseCode: 'CST 204',
        courseName: 'Data Structures',
        credits: 4,
        letterGrade: 'A',
        gradePoint: 4.0,
        semester: '2025/04',
        isRetake: true,
        gradeStatus: 'graded',
      },
      {
        id: 'g-low',
        courseCode: 'CST205',
        courseName: 'Digital Logic',
        credits: 4,
        letterGrade: 'B',
        gradePoint: 3.0,
        semester: '2024/09',
        gradeStatus: 'graded',
      },
      {
        id: 'g-ct',
        courseCode: 'BSC121',
        courseName: 'Calculus I A',
        credits: 5,
        letterGrade: 'A',
        gradePoint: 0,
        gradeStatus: 'credit_transfer',
      },
    ];

    const res = retakeSvc.generateRecommendations({
      grades,
      targetCGPA: 3.8,
    });

    // Only Digital Logic (3.0) should appear (Data Structures is already A, Calculus is CT)
    expect(res.recommendations).toHaveLength(1);
    expect(res.recommendations[0].courseId).toBe('g-low');
    // Current CGPA = (4*4.0 + 4*3.0) / 8 = 3.50. Retaking Digital Logic to 4.0 -> 4.00 (+0.50 CGPA)
    expect(res.recommendations[0].cgpaImpact).toBe(0.5);
    expect(res.recommendations[0].resultingCGPA).toBe(4.0);
    expect(res.recommendations[0].reasoning).not.toContain('%');
  });

  it('excludes Pass/Fail courses like Industrial Training and Practicum from FuturePlanningService GPA calculations', () => {
    const currentGrades: Grade[] = [
      {
        id: 'g1',
        courseCode: 'CST301',
        courseName: 'Computer Composition',
        credits: 10,
        letterGrade: 'B',
        gradePoint: 3.0,
        semester: '2025/09',
        gradeStatus: 'graded',
      },
    ];

    const futureCourses: FutureCourse[] = [
      {
        id: 'f-intern',
        courseCode: 'CST 400',
        courseName: 'Industrial Training and Practicum',
        credits: 9,
        semester: '202609',
        source: 'study-plan',
      },
      {
        id: 'f-thesis',
        courseCode: 'CST 404',
        courseName: 'Thesis',
        credits: 10,
        semester: '202704',
        source: 'study-plan',
      },
    ];

    const mixedPlan = futureSvc.calculateRequirements({
      currentGrades,
      targetCGPA: 3.5,
      futureCourses,
    });

    // Only Thesis (10cr) counts toward GPA -> (10*3.0 + 10*4.0) / 20 = 3.50 (NOT diluted by 9cr Industrial Training!)
    expect(mixedPlan.requiredAverageGPA).toBe(4.0);
    expect(mixedPlan.isAchievable).toBe(true);
    expect(mixedPlan.suggestedDistribution).toHaveLength(1);
    expect(mixedPlan.suggestedDistribution[0].courseName).toBe('Thesis');
    const sprint = mixedPlan.scenarios.find((s) => s.kind === 'sprint')!;
    expect(sprint.resultingCGPA).toBe(3.5);
    expect(sprint.gradeDistribution['f-intern']).toBeUndefined();

    // Pass/Fail-only scope does not produce NaN or bogus GPA scenarios
    const pfOnlyPlan = futureSvc.calculateRequirements({
      currentGrades,
      targetCGPA: 3.5,
      futureCourses: [futureCourses[0]],
    });
    expect(pfOnlyPlan.suggestedDistribution).toHaveLength(0);
    expect(pfOnlyPlan.scenarios).toHaveLength(0);
    expect(pfOnlyPlan.requiredAverageGPA).toBe(0);
  });
});
