import { useMemo, useState } from 'react';
import { useGradeStore } from '../../store/useGradeStore';
import {
  compareSemesters,
  formatSemesterLabel,
  isGradeCountedInCGPA,
  normalizeSemesterCode,
} from '../../types/grade';
import { calculateCGPA } from '../../utils/cgpaCalculator';

interface TrendPoint {
  semesterKey: string;
  label: string;
  semesterGPA: number;
  cumulativeCGPA: number;
  credits: number;
  courseCount: number;
}

export function GPATrendChart() {
  const { grades } = useGradeStore();
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);

  const points: TrendPoint[] = useMemo(() => {
    const bySem = new Map<string, typeof grades>();
    for (const g of grades) {
      if (!isGradeCountedInCGPA(g)) continue;
      const key = normalizeSemesterCode(g.semester);
      if (!key) continue;
      const list = bySem.get(key) || [];
      list.push(g);
      bySem.set(key, list);
    }

    const sortedKeys = Array.from(bySem.keys()).sort((a, b) => compareSemesters(a, b));
    const accGrades: typeof grades = [];
    const result: TrendPoint[] = [];

    for (const key of sortedKeys) {
      const semGrades = bySem.get(key)!;
      const semRes = calculateCGPA(semGrades);
      accGrades.push(...semGrades);
      const cumRes = calculateCGPA(accGrades);
      result.push({
        semesterKey: key,
        label: formatSemesterLabel(key),
        semesterGPA: semRes.cgpa,
        cumulativeCGPA: cumRes.cgpa,
        credits: semRes.totalCredits,
        courseCount: semRes.courseCount,
      });
    }
    return result;
  }, [grades]);

  if (points.length < 2) return null;

  const width = 640;
  const height = 200;
  const padL = 36;
  const padR = 20;
  const padT = 18;
  const padB = 34;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;

  const minVal = Math.max(
    0,
    Math.floor(
      (Math.min(...points.map((p) => Math.min(p.semesterGPA, p.cumulativeCGPA))) - 0.3) * 2
    ) / 2
  );
  const maxVal = 4.0;
  const span = Math.max(0.5, maxVal - minVal);

  const getX = (idx: number) =>
    padL + (points.length === 1 ? plotW / 2 : (idx / (points.length - 1)) * plotW);
  const getY = (val: number) => padT + ((maxVal - val) / span) * plotH;

  const semPath = points
    .map((p, i) => `${i === 0 ? 'M' : 'L'} ${getX(i).toFixed(1)} ${getY(p.semesterGPA).toFixed(1)}`)
    .join(' ');
  const cumPath = points
    .map(
      (p, i) => `${i === 0 ? 'M' : 'L'} ${getX(i).toFixed(1)} ${getY(p.cumulativeCGPA).toFixed(1)}`
    )
    .join(' ');

  const yTicks = [maxVal, +(minVal + span * 0.66).toFixed(1), +(minVal + span * 0.33).toFixed(1), minVal];
  const activePoint = hoveredIdx !== null ? points[hoveredIdx] : points[points.length - 1];

  return (
    <div className="rounded-2xl bg-white border border-gray-200 shadow-sm p-5">
      <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
        <div>
          <h3 className="text-sm font-semibold text-gray-900">学期 GPA 与累计 CGPA 走势</h3>
          <p className="text-[11px] text-gray-400">
            {activePoint.label}：学期 GPA{' '}
            <span className="font-semibold text-indigo-600">
              {activePoint.semesterGPA.toFixed(2)}
            </span>{' '}
            · 累计 CGPA{' '}
            <span className="font-semibold text-primary-600">
              {activePoint.cumulativeCGPA.toFixed(2)}
            </span>{' '}
            （{activePoint.courseCount} 门 · {activePoint.credits} 学分）
          </p>
        </div>

        <div className="flex items-center gap-4 text-[11px]">
          <span className="flex items-center gap-1.5 text-gray-600">
            <span className="w-3 h-0.5 bg-primary-600 inline-block rounded" />
            累计 CGPA
          </span>
          <span className="flex items-center gap-1.5 text-gray-600">
            <span className="w-3 h-0.5 bg-indigo-400 inline-block rounded border-b border-dashed border-indigo-400" />
            学期 GPA
          </span>
        </div>
      </div>

      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="w-full h-44 select-none"
        onMouseLeave={() => setHoveredIdx(null)}
      >
        {/* 网格线与 Y 轴刻度 */}
        {yTicks.map((tick, i) => {
          const y = getY(tick);
          return (
            <g key={i}>
              <line
                x1={padL}
                y1={y}
                x2={width - padR}
                y2={y}
                stroke="#f1f5f9"
                strokeWidth="1"
              />
              <text
                x={padL - 6}
                y={y + 3}
                textAnchor="end"
                className="fill-gray-400 text-[10px]"
              >
                {tick.toFixed(1)}
              </text>
            </g>
          );
        })}

        {/* 学期 GPA 折线 */}
        <path
          d={semPath}
          fill="none"
          stroke="#818cf8"
          strokeWidth="2"
          strokeDasharray="4 3"
          strokeLinecap="round"
          strokeLinejoin="round"
        />

        {/* 累计 CGPA 折线 */}
        <path
          d={cumPath}
          fill="none"
          stroke="#2563eb"
          strokeWidth="2.5"
          strokeLinecap="round"
          strokeLinejoin="round"
        />

        {/* 数据点与 X 轴学期标签 */}
        {points.map((p, idx) => {
          const x = getX(idx);
          const ySem = getY(p.semesterGPA);
          const yCum = getY(p.cumulativeCGPA);
          const isHovered = hoveredIdx === idx;
          return (
            <g
              key={p.semesterKey}
              onMouseEnter={() => setHoveredIdx(idx)}
              className="cursor-pointer"
            >
              {isHovered && (
                <line
                  x1={x}
                  y1={padT}
                  x2={x}
                  y2={height - padB}
                  stroke="#e2e8f0"
                  strokeWidth="1"
                />
              )}
              <circle
                cx={x}
                cy={ySem}
                r={isHovered ? 4.5 : 3}
                fill="#ffffff"
                stroke="#818cf8"
                strokeWidth="2"
              />
              <circle
                cx={x}
                cy={yCum}
                r={isHovered ? 5 : 3.5}
                fill="#2563eb"
                stroke="#ffffff"
                strokeWidth="1.5"
              />
              <text
                x={x}
                y={height - 10}
                textAnchor="middle"
                className={`text-[10px] ${
                  isHovered ? 'fill-primary-700 font-semibold' : 'fill-gray-400'
                }`}
              >
                {p.label.slice(2)}
              </text>
              {/* 宽热区方便 hover */}
              <rect
                x={x - plotW / Math.max(points.length * 2, 4)}
                y={padT}
                width={plotW / Math.max(points.length, 2)}
                height={plotH}
                fill="transparent"
              />
            </g>
          );
        })}
      </svg>
    </div>
  );
}
