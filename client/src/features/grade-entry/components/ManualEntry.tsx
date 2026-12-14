import { useState, useMemo } from 'react';
import { v4 as uuidv4 } from 'uuid';
import { useGradeStore } from '../../../store/useGradeStore';
import { GradeSelector } from '../../../components/grade/GradeSelector';
import type { GradeStatus, LetterGrade } from '../../../types/grade';
import {
  GRADE_POINT_MAP,
  formatSemesterLabel,
  isPassFailCourse,
  normalizeCourseCode,
} from '../../../types/grade';

interface FormData {
  courseName: string;
  courseCode: string;
  credits: number;
  letterGrade: LetterGrade;
  gradeStatus: GradeStatus;
  passFailResult: 'P' | 'NP';
  semester: string;
}

const initialFormData: FormData = {
  courseName: '',
  courseCode: '',
  credits: 3,
  letterGrade: 'A',
  gradeStatus: 'graded',
  passFailResult: 'P',
  semester: '',
};

export function ManualEntry() {
  const { addGrade, studyPlan } = useGradeStore();
  const [formData, setFormData] = useState<FormData>(initialFormData);
  const [showSuggestions, setShowSuggestions] = useState(false);

  // 接入 Study Plan 自动补全
  const suggestions = useMemo(() => {
    const q = formData.courseName.trim().toLowerCase();
    if (!studyPlan || q.length < 1) return [];
    const results: {
      courseName: string;
      courseCode: string;
      credits: number;
      semesterLabel: string;
    }[] = [];

    for (const sem of studyPlan.semesters) {
      for (const c of sem.courses) {
        if (c.kind === 'gen-elective') continue;
        if (
          c.courseName.toLowerCase().includes(q) ||
          c.courseCode.toLowerCase().includes(q) ||
          normalizeCourseCode(c.courseCode).toLowerCase().includes(q)
        ) {
          results.push({
            courseName: c.courseName,
            courseCode: c.courseCode,
            credits: c.credits,
            semesterLabel: sem.semesterCode ? formatSemesterLabel(sem.semesterCode) : '',
          });
        }
      }
    }
    return results.slice(0, 6);
  }, [formData.courseName, studyPlan]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();

    if (!formData.courseName.trim()) {
      alert('请输入课程名称');
      return;
    }

    const isGraded = formData.gradeStatus === 'graded';
    const rawMap: Partial<Record<GradeStatus, string>> = {
      credit_transfer: 'CT',
      pass_fail: formData.passFailResult,
      exempt: 'EX',
      excluded_transfer: '未转入',
    };

    addGrade({
      id: uuidv4(),
      courseName: formData.courseName.trim(),
      courseCode: formData.courseCode.trim() || undefined,
      credits: formData.credits,
      letterGrade: isGraded ? formData.letterGrade : 'A',
      gradePoint: isGraded ? GRADE_POINT_MAP[formData.letterGrade] : 0,
      gradeStatus: formData.gradeStatus,
      rawGradeText: isGraded ? undefined : rawMap[formData.gradeStatus],
      semester: formData.semester.trim() || undefined,
    });

    setFormData({ ...initialFormData, semester: formData.semester });
    setShowSuggestions(false);
  };

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <div className="relative">
          <label className="block text-sm font-medium text-gray-700 mb-1">
            课程名称 <span className="text-red-500">*</span>
          </label>
          <input
            type="text"
            value={formData.courseName}
            onFocus={() => setShowSuggestions(true)}
            onBlur={() => setTimeout(() => setShowSuggestions(false), 180)}
            onChange={(e) => {
              const nameVal = e.target.value;
              const autoPF = isPassFailCourse({ courseName: nameVal, courseCode: formData.courseCode });
              setFormData({
                ...formData,
                courseName: nameVal,
                gradeStatus: autoPF ? 'pass_fail' : formData.gradeStatus,
              });
              setShowSuggestions(true);
            }}
            className="w-full border border-gray-300 rounded-lg px-3 py-2 focus:ring-2 focus:ring-primary-500 focus:border-primary-500"
            placeholder={studyPlan ? '支持联想 Study Plan 课程' : '如：Software Engineering'}
            required
          />

          {showSuggestions && suggestions.length > 0 && (
            <div className="absolute left-0 right-0 top-full mt-1 z-20 bg-white border border-gray-200 rounded-xl shadow-lg overflow-hidden">
              {suggestions.map((s, idx) => (
                <button
                  key={`${s.courseCode}-${idx}`}
                  type="button"
                  onMouseDown={(e) => {
                    e.preventDefault();
                    const autoPF = isPassFailCourse({
                      courseName: s.courseName,
                      courseCode: s.courseCode,
                    });
                    setFormData({
                      ...formData,
                      courseName: s.courseName,
                      courseCode: s.courseCode,
                      credits: s.credits,
                      gradeStatus: autoPF ? 'pass_fail' : 'graded',
                      semester: s.semesterLabel || formData.semester,
                    });
                    setShowSuggestions(false);
                  }}
                  className="w-full text-left px-3 py-2 hover:bg-primary-50 flex items-center justify-between gap-2 border-b border-gray-50 last:border-0"
                >
                  <div className="min-w-0">
                    <p className="text-xs font-medium text-gray-900 truncate">{s.courseName}</p>
                    <p className="text-[11px] text-gray-400 font-mono">
                      {s.courseCode}
                      {s.semesterLabel ? ` · ${s.semesterLabel}` : ''}
                    </p>
                  </div>
                  <span className="text-xs font-semibold text-primary-600 flex-shrink-0">
                    {s.credits} 分
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>

        <div>
          <label className="block text-sm font-medium text-gray-700 mb-1">
            课程代码
          </label>
          <input
            type="text"
            value={formData.courseCode}
            onChange={(e) =>
              setFormData({ ...formData, courseCode: e.target.value })
            }
            className="w-full border border-gray-300 rounded-lg px-3 py-2 font-mono focus:ring-2 focus:ring-primary-500 focus:border-primary-500"
            placeholder="如：CST401"
          />
        </div>

        <div>
          <label className="block text-sm font-medium text-gray-700 mb-1">
            学分 <span className="text-red-500">*</span>
          </label>
          <input
            type="number"
            min="0.5"
            max="15"
            step="0.5"
            value={formData.credits}
            onChange={(e) =>
              setFormData({ ...formData, credits: parseFloat(e.target.value) || 0 })
            }
            className="w-full border border-gray-300 rounded-lg px-3 py-2 focus:ring-2 focus:ring-primary-500 focus:border-primary-500"
            required
          />
        </div>

        <div>
          <label className="block text-sm font-medium text-gray-700 mb-1">
            成绩计入方式
          </label>
          <select
            value={formData.gradeStatus}
            onChange={(e) =>
              setFormData({ ...formData, gradeStatus: e.target.value as GradeStatus })
            }
            className="w-full border border-gray-300 rounded-lg px-3 py-2 focus:ring-2 focus:ring-primary-500 focus:border-primary-500"
          >
            <option value="graded">正常计入 CGPA（绩点制）</option>
            <option value="credit_transfer">转专业转学分 CT（计入毕业学分，不计 CGPA）</option>
            <option value="pass_fail">通过制 Pass/Fail（如 Industrial Training、MPU4.1，不计 CGPA）</option>
            <option value="exempt">免修 EX（计入毕业学分，不计 CGPA）</option>
            <option value="excluded_transfer">原专业未转入（仅存档，不计入 CGPA 与通识池）</option>
          </select>
        </div>

        {formData.gradeStatus === 'graded' && (
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">
              成绩绩点 <span className="text-red-500">*</span>
            </label>
            <GradeSelector
              value={formData.letterGrade}
              onChange={(grade) => setFormData({ ...formData, letterGrade: grade })}
            />
          </div>
        )}

        {formData.gradeStatus === 'pass_fail' && (
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">
              通过结果（不计绩点）
            </label>
            <select
              value={formData.passFailResult}
              onChange={(e) =>
                setFormData({
                  ...formData,
                  passFailResult: e.target.value as 'P' | 'NP',
                })
              }
              className="w-full border border-gray-300 rounded-lg px-3 py-2 focus:ring-2 focus:ring-primary-500 focus:border-primary-500"
            >
              <option value="P">通过 (Pass / P) — 计入毕业学分</option>
              <option value="NP">不通过 (Fail / NP) — 不获学分，需重修</option>
            </select>
          </div>
        )}

        <div
          className={
            formData.gradeStatus === 'graded' || formData.gradeStatus === 'pass_fail'
              ? ''
              : 'md:col-span-2'
          }
        >
          <label className="block text-sm font-medium text-gray-700 mb-1">
            学期
          </label>
          <input
            type="text"
            value={formData.semester}
            onChange={(e) =>
              setFormData({ ...formData, semester: e.target.value })
            }
            className="w-full border border-gray-300 rounded-lg px-3 py-2 font-mono focus:ring-2 focus:ring-primary-500 focus:border-primary-500"
            placeholder="如：2026/04"
          />
        </div>
      </div>

      <button
        type="submit"
        className="w-full bg-primary-600 text-white py-2.5 rounded-lg font-medium hover:bg-primary-700 transition-colors"
      >
        添加课程
      </button>
    </form>
  );
}
