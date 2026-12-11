import { useState, useCallback, useEffect } from 'react';
import { useDropzone } from 'react-dropzone';
import { v4 as uuidv4 } from 'uuid';
import type {
  StudyPlan,
  StudyPlanCourse,
  StudyPlanParseResult,
  StudyPlanSemester,
} from '../../types/grade';
import {
  expandCourseCodes,
  formatSemesterLabel,
  normalizeSemesterCode,
} from '../../types/grade';

interface StudyPlanImportModalProps {
  isOpen: boolean;
  hasExistingPlan: boolean;
  onClose: () => void;
  onConfirm: (params: {
    plan: StudyPlan;
    mode: 'replace' | 'merge';
    alsoAddToFuture: boolean;
  }) => void;
}

type InputTab = 'file' | 'paste';

const DOC_EXTENSIONS = new Set([
  'pdf',
  'doc',
  'docx',
  'xlsx',
  'xls',
  'csv',
  'json',
  'txt',
  'tsv',
]);

const ALL_SUPPORTED_EXTENSIONS = new Set([
  ...DOC_EXTENSIONS,
  'png',
  'jpg',
  'jpeg',
  'webp',
  'bmp',
  'gif',
  'tif',
  'tiff',
]);

function isSupportedFile(file: File): boolean {
  const ext = file.name.toLowerCase().split('.').pop() || '';
  return file.type.startsWith('image/') || ALL_SUPPORTED_EXTENSIONS.has(ext);
}

/**
 * 从剪贴板提取粘贴的文件（支持任意格式文件 + 截图）。
 * macOS 访达复制 PDF/Word/Excel 时可能附带一张系统图标缩略图 image.png，
 * 因此若同时存在文档类文件与图片，优先取文档本体。
 */
function extractPastedFile(clipboardData: DataTransfer): File | null {
  const candidates: File[] = [];
  if (clipboardData.files && clipboardData.files.length > 0) {
    for (let i = 0; i < clipboardData.files.length; i++) {
      candidates.push(clipboardData.files[i]);
    }
  }
  if (candidates.length === 0 && clipboardData.items) {
    for (let i = 0; i < clipboardData.items.length; i++) {
      const item = clipboardData.items[i];
      if (item.kind === 'file') {
        const f = item.getAsFile();
        if (f) candidates.push(f);
      }
    }
  }
  if (candidates.length === 0) return null;

  const docFile = candidates.find((f) => {
    const ext = f.name.toLowerCase().split('.').pop() || '';
    return DOC_EXTENSIONS.has(ext);
  });
  if (docFile) return docFile;

  const supported = candidates.find(isSupportedFile);
  if (supported) {
    if (!supported.name || supported.name === 'image.png') {
      const ext = supported.type.split('/')[1] || 'png';
      return new File([supported], `pasted-study-plan.${ext}`, {
        type: supported.type || 'image/png',
      });
    }
    return supported;
  }

  return candidates[0];
}

export function StudyPlanImportModal({
  isOpen,
  hasExistingPlan,
  onClose,
  onConfirm,
}: StudyPlanImportModalProps) {
  const [activeTab, setActiveTab] = useState<InputTab>('file');
  const [pasteText, setPasteText] = useState('');
  const [isParsing, setIsParsing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [parserUsed, setParserUsed] = useState<string>('');

  // Step 2: 可编辑预览状态
  const [draftPlan, setDraftPlan] = useState<StudyPlan | null>(null);
  const [selectedSemIds, setSelectedSemIds] = useState<Set<string>>(new Set());
  const [importMode, setImportMode] = useState<'replace' | 'merge'>(
    hasExistingPlan ? 'merge' : 'replace'
  );
  const [alsoAddToFuture, setAlsoAddToFuture] = useState(false);

  useEffect(() => {
    if (isOpen) {
      setImportMode(hasExistingPlan ? 'merge' : 'replace');
    }
  }, [isOpen, hasExistingPlan]);

  const resetDraft = () => {
    setDraftPlan(null);
    setSelectedSemIds(new Set());
    setWarnings([]);
    setParserUsed('');
    setError(null);
  };

  const handleClose = () => {
    resetDraft();
    setPasteText('');
    onClose();
  };

  const applyParseResult = (data: StudyPlanParseResult) => {
    setDraftPlan(data.plan);
    setSelectedSemIds(new Set(data.plan.semesters.map((s) => s.id)));
    setWarnings(data.warnings || []);
    setParserUsed(data.parserUsed || '');
    setError(null);
  };

  const uploadFileToParse = useCallback(async (file: File) => {
    setIsParsing(true);
    setError(null);
    try {
      const formData = new FormData();
      formData.append('file', file);

      const res = await fetch(
        `${import.meta.env.VITE_API_BASE_URL || ''}/api/v1/study-plan/parse-file`,
        {
          method: 'POST',
          body: formData,
        }
      );

      const json = await res.json();
      if (!res.ok || !json.success) {
        setError(json.error || '文件解析失败，请检查文件格式');
        return;
      }

      applyParseResult(json.data);
    } catch {
      setError('无法连接到后端解析服务，请确认后端服务已启动');
    } finally {
      setIsParsing(false);
    }
  }, []);

  const parseRawText = useCallback(async (textToParse: string) => {
    if (!textToParse.trim()) {
      setError('请先粘贴培养方案表格文本或 JSON');
      return;
    }
    setIsParsing(true);
    setError(null);
    try {
      const res = await fetch(
        `${import.meta.env.VITE_API_BASE_URL || ''}/api/v1/study-plan/parse-text`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            text: textToParse,
            sourceName: '剪贴板粘贴',
          }),
        }
      );
      const json = await res.json();
      if (!res.ok || !json.success) {
        setError(json.error || '文本解析失败');
        return;
      }
      applyParseResult(json.data);
    } catch {
      setError('无法连接到后端解析服务，请确认后端服务已启动');
    } finally {
      setIsParsing(false);
    }
  }, []);

  const handleParseText = async () => {
    await parseRawText(pasteText);
  };

  // 支持在弹窗内直接 Ctrl+V / Cmd+V 粘贴任意支持的文件（PDF/DOC/DOCX/XLSX/CSV/JSON/图片）或表格文本！
  useEffect(() => {
    if (!isOpen || draftPlan) return;
    const onPaste = (e: ClipboardEvent) => {
      const cd = e.clipboardData;
      if (!cd) return;

      // 1) 优先检测剪贴板中的文件本体（支持所有允许格式，不仅限图片）
      const pastedFile = extractPastedFile(cd);
      if (pastedFile) {
        e.preventDefault();
        if (!isSupportedFile(pastedFile)) {
          setError(
            `不支持粘贴的文件格式「${pastedFile.name}」。支持 PDF、DOC/DOCX、XLSX/CSV、JSON 及常见图片格式`
          );
          return;
        }
        uploadFileToParse(pastedFile);
        return;
      }

      // 2) 若当前焦点不在输入框/文本域内，且剪贴板是文本
      const target = e.target as HTMLElement | null;
      const isEditingField =
        target &&
        (target.tagName === 'TEXTAREA' ||
          target.tagName === 'INPUT' ||
          target.isContentEditable);
      if (isEditingField) return;

      const text = cd.getData('text/plain')?.trim();
      if (!text) return;

      e.preventDefault();
      // 检测是否只是浏览器因沙箱限制只粘贴出了单个文件名（如 "StudyPlan.pdf"）
      if (
        !text.includes('\n') &&
        /^[^/\\:*?"<>|]+\.(pdf|docx?|xlsx?|csv|json|png|jpe?g|webp|bmp|gif|tiff?)$/i.test(text)
      ) {
        setError(
          `当前浏览器仅粘贴了文件名「${text}」而未附带文件本体（部分浏览器会拦截从系统文件管理器直接粘贴非图片文件），请将该文件直接拖入虚线框或点击选择。`
        );
        return;
      }

      setPasteText(text);
      setActiveTab('paste');
      parseRawText(text);
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [isOpen, draftPlan, uploadFileToParse, parseRawText]);

  const { getRootProps, getInputProps, isDragActive } = useDropzone({
    onDrop: (acceptedFiles) => {
      const file = acceptedFiles[0];
      if (file) uploadFileToParse(file);
    },
    maxFiles: 1,
    accept: {
      'application/pdf': ['.pdf'],
      'application/msword': ['.doc'],
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document': ['.docx'],
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': ['.xlsx'],
      'application/vnd.ms-excel': ['.xls'],
      'text/csv': ['.csv'],
      'application/json': ['.json'],
      'text/plain': ['.txt', '.tsv'],
      'image/*': ['.png', '.jpg', '.jpeg', '.webp', '.bmp', '.gif', '.tif', '.tiff'],
    },
  });

  // ─── 预览编辑辅助函数 ───
  const toggleSemester = (semId: string) => {
    setSelectedSemIds((prev) => {
      const next = new Set(prev);
      if (next.has(semId)) next.delete(semId);
      else next.add(semId);
      return next;
    });
  };

  const toggleAllSemesters = () => {
    if (!draftPlan) return;
    if (selectedSemIds.size === draftPlan.semesters.length) {
      setSelectedSemIds(new Set());
    } else {
      setSelectedSemIds(new Set(draftPlan.semesters.map((s) => s.id)));
    }
  };

  const updateSemesterField = (
    semId: string,
    updates: Partial<StudyPlanSemester>
  ) => {
    setDraftPlan((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        semesters: prev.semesters.map((s) =>
          s.id === semId ? { ...s, ...updates } : s
        ),
      };
    });
  };

  const updateCourseField = (
    semId: string,
    courseId: string,
    updates: Partial<StudyPlanCourse>
  ) => {
    setDraftPlan((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        semesters: prev.semesters.map((s) => {
          if (s.id !== semId) return s;
          return {
            ...s,
            courses: s.courses.map((c) => {
              if (c.id !== courseId) return c;
              const nextCode =
                updates.courseCode !== undefined ? updates.courseCode : c.courseCode;
              return {
                ...c,
                ...updates,
                normalizedCodes:
                  c.kind === 'gen-elective' ? [] : expandCourseCodes(nextCode),
              };
            }),
          };
        }),
      };
    });
  };

  const removeCourseFromDraft = (semId: string, courseId: string) => {
    setDraftPlan((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        semesters: prev.semesters.map((s) =>
          s.id === semId
            ? { ...s, courses: s.courses.filter((c) => c.id !== courseId) }
            : s
        ),
      };
    });
  };

  const addEmptyCourseToDraft = (semId: string) => {
    setDraftPlan((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        semesters: prev.semesters.map((s) =>
          s.id === semId
            ? {
                ...s,
                courses: [
                  ...s.courses,
                  {
                    id: `spc-${uuidv4().slice(0, 8)}`,
                    courseName: '新课程',
                    courseCode: '',
                    normalizedCodes: [],
                    credits: 3,
                    kind: 'required',
                  },
                ],
              }
            : s
        ),
      };
    });
  };

  const handleSave = () => {
    if (!draftPlan) return;
    const chosenSemesters = draftPlan.semesters
      .filter((s) => selectedSemIds.has(s.id) && s.courses.length > 0)
      .map((s) => {
        const normSem = normalizeSemesterCode(s.semesterCode);
        return {
          ...s,
          semesterCode: normSem,
          label:
            s.label ||
            (normSem ? formatSemesterLabel(normSem) : '未指定学期'),
          courses: s.courses.filter(
            (c) => c.courseName.trim().length > 0 && c.credits > 0
          ),
        };
      })
      .filter((s) => s.courses.length > 0);

    if (chosenSemesters.length === 0) {
      setError('请至少勾选一个包含有效课程的学期');
      return;
    }

    onConfirm({
      plan: {
        ...draftPlan,
        semesters: chosenSemesters,
        importedAt: Date.now(),
      },
      mode: importMode,
      alsoAddToFuture,
    });
    handleClose();
  };

  if (!isOpen) return null;

  const totalSelectedCourses = draftPlan
    ? draftPlan.semesters
        .filter((s) => selectedSemIds.has(s.id))
        .reduce((sum, s) => sum + s.courses.length, 0)
    : 0;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 backdrop-blur-xs p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) handleClose();
      }}
    >
      <div className="bg-white rounded-2xl shadow-2xl border border-gray-200 w-full max-w-4xl max-h-[88vh] flex flex-col overflow-hidden">
        {/* Header */}
        <div className="px-6 py-4 border-b border-gray-100 flex items-center justify-between">
          <div>
            <h3 className="text-lg font-semibold text-gray-900">
              {draftPlan ? '核对解析结果并选择导入学期' : '导入专业培养方案（Study Plan）'}
            </h3>
            <p className="text-xs text-gray-500 mt-0.5">
              {draftPlan
                ? '可自由勾选导入单个或多个学期，直接编辑课程代码、学分与学期号'
                : '支持 PDF、Word（DOC/DOCX）、Excel/CSV、JSON、图片，可直接拖拽、选择或 Ctrl+V / ⌘V 粘贴文件与表格'}
            </p>
          </div>
          <button
            type="button"
            onClick={handleClose}
            className="p-1.5 rounded-lg text-gray-400 hover:text-gray-600 hover:bg-gray-100 transition-colors"
            aria-label="关闭"
          >
            <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.75}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-6 space-y-4">
          {error && (
            <div className="px-4 py-3 bg-red-50 border border-red-200 rounded-xl">
              <p className="text-xs text-red-600">{error}</p>
            </div>
          )}

          {!draftPlan ? (
            <>
              {/* 输入方式切换 */}
              <div className="flex gap-2 p-1 bg-gray-100 rounded-xl w-fit">
                <button
                  type="button"
                  onClick={() => {
                    setActiveTab('file');
                    setError(null);
                  }}
                  className={`px-4 py-1.5 rounded-lg text-sm font-medium transition-all ${
                    activeTab === 'file'
                      ? 'bg-white text-primary-700 shadow-xs'
                      : 'text-gray-500 hover:text-gray-800'
                  }`}
                >
                  选择 / 拖拽文件
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setActiveTab('paste');
                    setError(null);
                  }}
                  className={`px-4 py-1.5 rounded-lg text-sm font-medium transition-all ${
                    activeTab === 'paste'
                      ? 'bg-white text-primary-700 shadow-xs'
                      : 'text-gray-500 hover:text-gray-800'
                  }`}
                >
                  粘贴文本 / 文件 / 截图
                </button>
              </div>

              {activeTab === 'file' ? (
                <div
                  {...getRootProps()}
                  className={`border-2 border-dashed rounded-2xl p-10 text-center cursor-pointer transition-all ${
                    isDragActive
                      ? 'border-primary-500 bg-primary-50/60'
                      : 'border-gray-300 hover:border-primary-400 hover:bg-gray-50/50'
                  }`}
                >
                  <input {...getInputProps()} />
                  <div className="w-12 h-12 mx-auto rounded-xl bg-primary-50 text-primary-600 flex items-center justify-center mb-3">
                    <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={1.75}>
                      <path strokeLinecap="round" strokeLinejoin="round" d="M3 16.5v2.25A2.25 2.25 0 005.25 21h13.5A2.25 2.25 0 0021 18.75V16.5m-13.5-9L12 3m0 0l4.5 4.5M12 3v13.5" />
                    </svg>
                  </div>
                  <p className="text-sm font-medium text-gray-800">
                    {isParsing ? '正在解析培养方案，请稍候...' : '拖拽 Study Plan 文件到这里，或点击选择'}
                  </p>
                  <p className="text-xs text-gray-500 mt-1.5">
                    支持 <span className="font-mono">PDF · DOCX · DOC · XLSX · CSV · JSON · PNG/JPG/WebP</span>
                  </p>
                  <p className="text-[11px] text-primary-600 mt-2">
                    提示：也可以直接按 <kbd className="px-1.5 py-0.5 bg-primary-50 border border-primary-200 rounded text-[10px]">Ctrl+V</kbd> / <kbd className="px-1.5 py-0.5 bg-primary-50 border border-primary-200 rounded text-[10px]">⌘V</kbd> 粘贴复制的任意文件、截图或表格文本
                  </p>
                </div>
              ) : (
                <div className="space-y-3">
                  <textarea
                    rows={9}
                    value={pasteText}
                    onChange={(e) => {
                      setPasteText(e.target.value);
                      setError(null);
                    }}
                    placeholder={`支持以下任意格式：\n1. 从 Excel / Word / PDF 复制的表格行（Tab 或空格分隔）\n2. 同学分享的标准 Study Plan JSON\n3. 手写课程清单，例如：\nSEMESTER 3 (18 WEEKS) - 2704\nThesis | CST 404 | Major Core | 6\nSoftware Engineering | CST 401* | Major Elective | 4\nARM Assembly Language | CST 402* | Major Elective | 3\n\n也可直接按 Ctrl+V / ⌘V 粘贴已复制的文件（PDF/Word/Excel/CSV/JSON）或截图`}
                    className="w-full px-4 py-3 border border-gray-200 rounded-xl text-sm font-mono focus:ring-2 focus:ring-primary-500/20 focus:border-primary-400"
                  />
                  <div className="flex justify-end">
                    <button
                      type="button"
                      onClick={handleParseText}
                      disabled={isParsing || !pasteText.trim()}
                      className="px-5 py-2 bg-primary-600 text-white rounded-xl text-sm font-medium hover:bg-primary-700 disabled:opacity-50 transition-colors"
                    >
                      {isParsing ? '解析中...' : '解析粘贴内容'}
                    </button>
                  </div>
                </div>
              )}

              {isParsing && (
                <div className="flex items-center justify-center gap-2 py-4 text-sm text-primary-600">
                  <svg className="animate-spin h-4 w-4" fill="none" viewBox="0 0 24 24">
                    <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                    <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
                  </svg>
                  <span>正在智能提取学期、课程代码与选修分组（图片 OCR 可能需要 2-5 秒）...</span>
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-2">
                <div className="p-3 rounded-xl bg-gray-50 border border-gray-100">
                  <p className="text-xs font-semibold text-gray-800">官方 PDF 最精准</p>
                  <p className="text-[11px] text-gray-500 mt-0.5">
                    内置坐标布局引擎，精准还原 XMUM 三栏 4 年培养方案、学期号及选修组
                  </p>
                </div>
                <div className="p-3 rounded-xl bg-gray-50 border border-gray-100">
                  <p className="text-xs font-semibold text-gray-800">单/多学期与整学年截图均可</p>
                  <p className="text-[11px] text-gray-500 mt-0.5">
                    内置多栏布局引擎，支持单学期、横向两学期、整学年一排甚至完整 4 年截图，支持随时追加合并
                  </p>
                </div>
                <div className="p-3 rounded-xl bg-gray-50 border border-gray-100">
                  <p className="text-xs font-semibold text-gray-800">同届同学 1 秒共享</p>
                  <p className="text-[11px] text-gray-500 mt-0.5">
                    核对保存后可一键导出 JSON 发给同专业同届同学，零误差直接导入
                  </p>
                </div>
              </div>
            </>
          ) : (
            /* ─── STEP 2: 可编辑解析预览 ─── */
            <div className="space-y-4">
              {/* 顶部摘要与方案名编辑 */}
              <div className="flex flex-wrap items-center justify-between gap-3 p-4 rounded-xl bg-primary-50/50 border border-primary-100">
                <div className="flex flex-wrap items-center gap-3 flex-1 min-w-[240px]">
                  <input
                    type="text"
                    value={draftPlan.name}
                    onChange={(e) =>
                      setDraftPlan({ ...draftPlan, name: e.target.value })
                    }
                    className="px-3 py-1.5 bg-white border border-primary-200 rounded-lg text-sm font-semibold text-gray-900 flex-1 min-w-[180px]"
                    placeholder="培养方案名称"
                  />
                  {draftPlan.intake && (
                    <span className="px-2.5 py-1 rounded-lg bg-white border border-primary-200 text-xs font-medium text-primary-700">
                      Intake {draftPlan.intake}
                    </span>
                  )}
                  <span className="text-xs text-gray-500">
                    共识别 {draftPlan.semesters.length} 个学期 · 已选 {selectedSemIds.size} 个（{totalSelectedCourses} 门课）
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={toggleAllSemesters}
                    className="px-3 py-1.5 text-xs font-medium text-primary-700 bg-white border border-primary-200 rounded-lg hover:bg-primary-50"
                  >
                    {selectedSemIds.size === draftPlan.semesters.length ? '取消全选' : '全选学期'}
                  </button>
                  <button
                    type="button"
                    onClick={resetDraft}
                    className="px-3 py-1.5 text-xs font-medium text-gray-600 bg-white border border-gray-200 rounded-lg hover:bg-gray-50"
                  >
                    重新上传
                  </button>
                </div>
              </div>

              {warnings.length > 0 && (
                <div className="px-4 py-2.5 bg-amber-50 border border-amber-200 rounded-xl space-y-1">
                  {warnings.map((w, idx) => (
                    <p key={idx} className="text-xs text-amber-800">
                      • {w}
                    </p>
                  ))}
                </div>
              )}

              {/* 导入模式选择（如果已有旧方案） */}
              {hasExistingPlan && (
                <div className="flex flex-wrap items-center gap-4 px-4 py-2.5 bg-gray-50 border border-gray-200 rounded-xl text-xs">
                  <span className="font-medium text-gray-700">导入方式：</span>
                  <label className="flex items-center gap-1.5 cursor-pointer">
                    <input
                      type="radio"
                      name="importMode"
                      checked={importMode === 'merge'}
                      onChange={() => setImportMode('merge')}
                      className="text-primary-600"
                    />
                    <span>追加 / 合并到现有培养方案</span>
                  </label>
                  <label className="flex items-center gap-1.5 cursor-pointer">
                    <input
                      type="radio"
                      name="importMode"
                      checked={importMode === 'replace'}
                      onChange={() => setImportMode('replace')}
                      className="text-primary-600"
                    />
                    <span>替换现有培养方案</span>
                  </label>
                </div>
              )}

              {/* 学期卡片列表 */}
              <div className="space-y-3">
                {draftPlan.semesters.map((sem) => {
                  const checked = selectedSemIds.has(sem.id);
                  return (
                    <div
                      key={sem.id}
                      className={`rounded-xl border transition-all overflow-hidden ${
                        checked
                          ? 'border-primary-200 bg-white'
                          : 'border-gray-200 bg-gray-50/70 opacity-65'
                      }`}
                    >
                      <div className="px-4 py-2.5 bg-gray-50/80 border-b border-gray-100 flex flex-wrap items-center justify-between gap-2">
                        <label className="flex items-center gap-2.5 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => toggleSemester(sem.id)}
                            className="w-4 h-4 rounded text-primary-600 focus:ring-primary-500"
                          />
                          <span className="text-sm font-semibold text-gray-900">
                            {sem.label}
                          </span>
                        </label>

                        <div className="flex items-center gap-2">
                          <span className="text-[11px] text-gray-400">学期号:</span>
                          <input
                            type="text"
                            value={sem.semesterCode ? formatSemesterLabel(sem.semesterCode) : ''}
                            onChange={(e) => {
                              const raw = e.target.value;
                              const norm = normalizeSemesterCode(raw);
                              updateSemesterField(sem.id, {
                                semesterCode: norm || raw,
                                label: norm ? formatSemesterLabel(norm) : sem.label,
                              });
                            }}
                            placeholder="如 2704"
                            className="w-24 px-2 py-1 text-xs font-mono bg-white border border-gray-200 rounded-md"
                          />
                          <button
                            type="button"
                            onClick={() => addEmptyCourseToDraft(sem.id)}
                            className="px-2 py-1 text-[11px] font-medium text-primary-700 bg-primary-50 hover:bg-primary-100 rounded-md"
                          >
                            + 加课
                          </button>
                        </div>
                      </div>

                      {sem.electiveGroups.length > 0 && (
                        <div className="px-4 py-1.5 bg-indigo-50/50 border-b border-indigo-100 flex flex-wrap gap-2">
                          {sem.electiveGroups.map((eg) => (
                            <span
                              key={eg.id}
                              className="text-[11px] text-indigo-700 font-medium"
                            >
                              选修规则：{eg.ruleText}（任选 {eg.pickCount} 门）
                            </span>
                          ))}
                        </div>
                      )}

                      <div className="divide-y divide-gray-100">
                        {sem.courses.map((course) => (
                          <div
                            key={course.id}
                            className="px-4 py-2 flex flex-wrap items-center gap-2 text-sm"
                          >
                            <input
                              type="text"
                              value={course.courseCode}
                              onChange={(e) =>
                                updateCourseField(sem.id, course.id, {
                                  courseCode: e.target.value,
                                })
                              }
                              placeholder="课程代码"
                              className="w-28 px-2 py-1 text-xs font-mono border border-gray-200 rounded-md"
                            />
                            <input
                              type="text"
                              value={course.courseName}
                              onChange={(e) =>
                                updateCourseField(sem.id, course.id, {
                                  courseName: e.target.value,
                                })
                              }
                              placeholder="课程名称"
                              className="flex-1 min-w-[180px] px-2 py-1 text-xs border border-gray-200 rounded-md"
                            />
                            <div className="flex items-center gap-1">
                              <input
                                type="number"
                                min="0.5"
                                max="15"
                                step="0.5"
                                value={course.credits}
                                onChange={(e) =>
                                  updateCourseField(sem.id, course.id, {
                                    credits: parseFloat(e.target.value) || 0,
                                  })
                                }
                                className="w-16 px-2 py-1 text-xs text-center border border-gray-200 rounded-md"
                              />
                              <span className="text-[11px] text-gray-400">学分</span>
                            </div>
                            <span
                              className={`px-2 py-0.5 rounded text-[10px] font-medium ${
                                course.kind === 'gen-elective'
                                  ? 'bg-teal-50 text-teal-700'
                                  : course.kind === 'elective'
                                  ? 'bg-indigo-50 text-indigo-700'
                                  : 'bg-gray-100 text-gray-600'
                              }`}
                            >
                              {course.kind === 'gen-elective'
                                ? '通识占位'
                                : course.kind === 'elective'
                                ? '选修'
                                : '必修'}
                            </span>
                            <button
                              type="button"
                              onClick={() => removeCourseFromDraft(sem.id, course.id)}
                              className="text-gray-400 hover:text-red-500 px-1 text-xs"
                              title="删除该课程"
                            >
                              ✕
                            </button>
                          </div>
                        ))}
                      </div>
                    </div>
                  );
                })}
              </div>

              {parserUsed && (
                <p className="text-[11px] text-gray-400 text-right">
                  解析引擎：{parserUsed}
                </p>
              )}
            </div>
          )}
        </div>

        {/* Footer */}
        {draftPlan && (
          <div className="px-6 py-4 border-t border-gray-100 bg-gray-50/70 flex flex-wrap items-center justify-between gap-3">
            <label className="flex items-center gap-2 text-xs text-gray-600 cursor-pointer">
              <input
                type="checkbox"
                checked={alsoAddToFuture}
                onChange={(e) => setAlsoAddToFuture(e.target.checked)}
                className="w-4 h-4 rounded text-primary-600 focus:ring-primary-500"
              />
              <span>保存后同时将所选学期的「未修必修课」载入未来规划</span>
            </label>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handleClose}
                className="px-4 py-2 text-sm font-medium text-gray-600 bg-white border border-gray-200 rounded-xl hover:bg-gray-100 transition-colors"
              >
                取消
              </button>
              <button
                type="button"
                onClick={handleSave}
                disabled={selectedSemIds.size === 0}
                className="px-5 py-2 text-sm font-medium text-white bg-primary-600 rounded-xl hover:bg-primary-700 disabled:opacity-50 shadow-xs transition-colors"
              >
                保存培养方案（{selectedSemIds.size} 个学期）
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
