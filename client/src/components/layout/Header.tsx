import { useMemo, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { useGradeStore } from '../../store/useGradeStore';
import { reconcileFutureCourses } from '../../utils/courseReconciliation';
import { DataBackupModal } from './DataBackupModal';

const navItems = [
  { path: '/', label: '成绩录入', icon: 'M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2' },
  { path: '/retake', label: '重修规划', icon: 'M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15' },
  { path: '/future', label: '未来规划', icon: 'M13 7h8m0 0v8m0-8l-8 8-4-4-6 6' },
];

export function Header() {
  const location = useLocation();
  const { futureCourses, grades, acSync, studyPlan, dismissedReconcileIds } = useGradeStore();
  const [backupOpen, setBackupOpen] = useState(false);

  const pendingReconcileCount = useMemo(
    () =>
      reconcileFutureCourses({
        futureCourses,
        grades,
        acSync,
        studyPlan,
        dismissedIds: dismissedReconcileIds,
      }).length,
    [futureCourses, grades, acSync, studyPlan, dismissedReconcileIds]
  );

  return (
    <header className="sticky top-0 z-50 bg-white/80 backdrop-blur-md border-b border-gray-200/60">
      <div className="max-w-6xl mx-auto px-4 sm:px-6">
        <div className="flex justify-between items-center h-14">
          <Link to="/" className="flex items-center gap-2 group">
            <div className="w-8 h-8 rounded-lg bg-gradient-to-br from-primary-500 to-primary-700 flex items-center justify-center shadow-sm">
              <span className="text-white font-bold text-sm">G</span>
            </div>
            <span className="text-lg font-semibold text-gray-900 tracking-tight">
              GPA<span className="text-primary-600">Calc</span>
            </span>
          </Link>

          <nav className="flex items-center gap-1">
            {navItems.map((item) => {
              const active = location.pathname === item.path;
              const showBadge = item.path === '/future' && pendingReconcileCount > 0;
              return (
                <Link
                  key={item.path}
                  to={item.path}
                  className={`relative flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-sm font-medium transition-all
                    ${active
                      ? 'bg-primary-50 text-primary-700 shadow-sm'
                      : 'text-gray-500 hover:text-gray-900 hover:bg-gray-100'
                    }`}
                >
                  <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.5}>
                    <path strokeLinecap="round" strokeLinejoin="round" d={item.icon} />
                  </svg>
                  <span className="hidden sm:inline">{item.label}</span>
                  {showBadge && (
                    <span
                      className="px-1.5 py-0.2 rounded-full text-[10px] font-bold bg-amber-500 text-white leading-4"
                      title={`有 ${pendingReconcileCount} 门未来课程可能需要核销`}
                    >
                      {pendingReconcileCount}
                    </span>
                  )}
                </Link>
              );
            })}

            <button
              type="button"
              onClick={() => setBackupOpen(true)}
              className="ml-1 flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium text-gray-500 hover:text-gray-900 hover:bg-gray-100 transition-colors"
              title="本地数据备份与恢复"
            >
              <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.5}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M3 16.5v2.25A2.25 2.25 0 005.25 21h13.5A2.25 2.25 0 0021 18.75V16.5M16.5 12L12 16.5m0 0L7.5 12m4.5 4.5V3" />
              </svg>
              <span className="hidden md:inline">备份</span>
            </button>
          </nav>
        </div>
      </div>

      <DataBackupModal isOpen={backupOpen} onClose={() => setBackupOpen(false)} />
    </header>
  );
}
