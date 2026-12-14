import { useState, useRef } from 'react';
import { useGradeStore } from '../../store/useGradeStore';

interface DataBackupModalProps {
  isOpen: boolean;
  onClose: () => void;
}

export function DataBackupModal({ isOpen, onClose }: DataBackupModalProps) {
  const { grades, futureCourses, studyPlan, exportBackupData, importBackupData } =
    useGradeStore();
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  if (!isOpen) return null;

  const handleExport = () => {
    try {
      const json = exportBackupData();
      const blob = new Blob([json], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      const dateStr = new Date().toISOString().slice(0, 10);
      a.href = url;
      a.download = `gpacalc-backup-${dateStr}.json`;
      a.click();
      URL.revokeObjectURL(url);
      setError(null);
      setMessage('已下载完整本地备份（含成绩、Study Plan 与未来规划）');
    } catch {
      setError('导出备份失败');
    }
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const summary = importBackupData(text);
      setError(null);
      setMessage(
        `恢复成功：${summary.gradesCount} 门成绩 · ${summary.futureCount} 门未来规划${
          summary.hasStudyPlan ? ' · 已恢复 Study Plan' : ''
        }`
      );
    } catch (err) {
      setMessage(null);
      setError(err instanceof Error ? err.message : '备份文件解析失败，请检查文件格式');
    } finally {
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 backdrop-blur-xs p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="bg-white rounded-2xl shadow-2xl border border-gray-200 w-full max-w-md overflow-hidden">
        <div className="px-6 py-4 border-b border-gray-100 flex items-center justify-between">
          <div>
            <h3 className="text-base font-semibold text-gray-900">本地数据备份与恢复</h3>
            <p className="text-xs text-gray-500 mt-0.5">
              所有数据仅保存在当前浏览器，换设备或清缓存前可一键备份
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-gray-400 hover:text-gray-600 hover:bg-gray-100"
            aria-label="关闭"
          >
            ✕
          </button>
        </div>

        <div className="p-6 space-y-4">
          <div className="grid grid-cols-3 gap-2.5 text-center">
            <div className="p-3 rounded-xl bg-gray-50 border border-gray-100">
              <p className="text-lg font-bold text-gray-900">{grades.length}</p>
              <p className="text-[11px] text-gray-500">成绩记录</p>
            </div>
            <div className="p-3 rounded-xl bg-gray-50 border border-gray-100">
              <p className="text-lg font-bold text-gray-900">{futureCourses.length}</p>
              <p className="text-[11px] text-gray-500">未来规划</p>
            </div>
            <div className="p-3 rounded-xl bg-gray-50 border border-gray-100">
              <p className="text-lg font-bold text-gray-900">
                {studyPlan ? `${studyPlan.semesters.length}学期` : '未导'}
              </p>
              <p className="text-[11px] text-gray-500">Study Plan</p>
            </div>
          </div>

          {error && (
            <div className="px-3.5 py-2.5 bg-red-50 border border-red-200 rounded-xl text-xs text-red-600">
              {error}
            </div>
          )}
          {message && (
            <div className="px-3.5 py-2.5 bg-emerald-50 border border-emerald-200 rounded-xl text-xs text-emerald-700">
              {message}
            </div>
          )}

          <div className="space-y-2.5">
            <button
              type="button"
              onClick={handleExport}
              className="w-full py-2.5 px-4 bg-primary-600 hover:bg-primary-700 text-white text-sm font-medium rounded-xl shadow-xs transition-colors"
            >
              导出全量备份 JSON
            </button>

            <input
              ref={fileInputRef}
              type="file"
              accept=".json,application/json"
              onChange={handleFileChange}
              className="hidden"
            />
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="w-full py-2.5 px-4 bg-gray-100 hover:bg-gray-200 text-gray-700 text-sm font-medium rounded-xl transition-colors"
            >
              从备份 JSON 恢复数据
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
