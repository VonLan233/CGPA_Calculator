import { useState, useCallback, useEffect } from 'react';
import { useDropzone } from 'react-dropzone';
import { v4 as uuidv4 } from 'uuid';
import { useGradeStore } from '../../../store/useGradeStore';
import type { Grade, LetterGrade } from '../../../types/grade';
import {
  ALL_GRADE_POINTS,
  GRADE_POINT_MAP,
  gradePointToLetterGrade,
} from '../../../types/grade';

interface RecognizedGrade {
  courseName: string;
  courseCode?: string;
  credits: number;
  letterGrade: LetterGrade;
  confidence: number;
}

export function ImageUpload() {
  const { addGrades } = useGradeStore();
  const [isProcessing, setIsProcessing] = useState(false);
  const [recognizedGrades, setRecognizedGrades] = useState<RecognizedGrade[]>([]);
  const [previewImage, setPreviewImage] = useState<string | null>(null);
  const [semesterLabel, setSemesterLabel] = useState('');
  const [error, setError] = useState<string | null>(null);

  const processFile = useCallback(async (file: File) => {
    const isPdf =
      file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf');

    if (!isPdf && file.type.startsWith('image/')) {
      const reader = new FileReader();
      reader.onload = () => setPreviewImage(reader.result as string);
      reader.readAsDataURL(file);
    } else {
      setPreviewImage(null);
    }

    setIsProcessing(true);
    setError(null);

    try {
      const formData = new FormData();
      formData.append(isPdf ? 'pdf' : 'image', file);
      const endpoint = isPdf ? '/api/v1/ocr/pdf' : '/api/v1/ocr/image';

      const response = await fetch(
        `${import.meta.env.VITE_API_BASE_URL || ''}${endpoint}`,
        {
          method: 'POST',
          body: formData,
        }
      );

      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const result = await response.json();

      if (result.success && result.data.grades && result.data.grades.length > 0) {
        setRecognizedGrades(result.data.grades);
      } else {
        setError(
          result.data?.warnings?.[0] ||
            '识别失败：' + (result.error || '未能从文件中识别到有效成绩')
        );
      }
    } catch (err) {
      console.error('OCR识别失败:', err);
      setError('OCR 服务连接失败，请确保后端服务已启动');
    } finally {
      setIsProcessing(false);
    }
  }, []);

  // 支持直接 Ctrl+V / ⌘V 粘贴成绩单截图或 PDF 文件
  useEffect(() => {
    if (recognizedGrades.length > 0) return;
    const onPaste = (e: ClipboardEvent) => {
      const cd = e.clipboardData;
      if (!cd) return;
      const files = cd.files;
      if (files && files.length > 0) {
        const target = Array.from(files).find(
          (f) => f.type.startsWith('image/') || f.type === 'application/pdf' || f.name.toLowerCase().endsWith('.pdf')
        );
        if (target) {
          e.preventDefault();
          processFile(target);
        }
      }
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [recognizedGrades.length, processFile]);

  const onDrop = useCallback(
    (acceptedFiles: File[]) => {
      const file = acceptedFiles[0];
      if (file) processFile(file);
    },
    [processFile]
  );

  const { getRootProps, getInputProps, isDragActive } = useDropzone({
    onDrop,
    accept: {
      'image/*': ['.png', '.jpg', '.jpeg', '.webp'],
      'application/pdf': ['.pdf'],
    },
    maxFiles: 1,
  });

  const updateRecognized = (index: number, updates: Partial<RecognizedGrade>) => {
    setRecognizedGrades((prev) =>
      prev.map((item, i) => (i === index ? { ...item, ...updates } : item))
    );
  };

  const removeRecognized = (index: number) => {
    setRecognizedGrades((prev) => prev.filter((_, i) => i !== index));
  };

  const handleConfirm = () => {
    const grades: Grade[] = recognizedGrades
      .filter((g) => g.courseName.trim() && g.credits > 0)
      .map((g) => ({
        id: uuidv4(),
        courseName: g.courseName.trim(),
        courseCode: g.courseCode?.trim() || undefined,
        credits: g.credits,
        letterGrade: g.letterGrade,
        gradePoint: GRADE_POINT_MAP[g.letterGrade],
        gradeStatus: 'graded',
        semester: semesterLabel.trim() || undefined,
      }));

    if (grades.length > 0) {
      addGrades(grades);
    }
    setRecognizedGrades([]);
    setPreviewImage(null);
  };

  const handleCancel = () => {
    setRecognizedGrades([]);
    setPreviewImage(null);
    setError(null);
  };

  return (
    <div className="space-y-4">
      {error && (
        <div className="px-3 py-2.5 bg-red-50 border border-red-200 rounded-xl">
          <p className="text-xs text-red-600">{error}</p>
        </div>
      )}

      {/* 上传区域 */}
      {recognizedGrades.length === 0 && (
        <div
          {...getRootProps()}
          className={`border-2 border-dashed rounded-xl p-8 text-center cursor-pointer transition-colors
            ${isDragActive
              ? 'border-primary-500 bg-primary-50'
              : 'border-gray-300 hover:border-primary-400'
            }`}
        >
          <input {...getInputProps()} />
          <div className="text-gray-600">
            <svg
              className="mx-auto h-12 w-12 text-gray-400"
              stroke="currentColor"
              fill="none"
              viewBox="0 0 48 48"
            >
              <path
                d="M28 8H12a4 4 0 00-4 4v20m32-12v8m0 0v8a4 4 0 01-4 4H12a4 4 0 01-4-4v-4m32-4l-3.172-3.172a4 4 0 00-5.656 0L28 28M8 32l9.172-9.172a4 4 0 015.656 0L28 28m0 0l4 4m4-24h8m-4-4v8m-12 4h.02"
                strokeWidth={2}
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
            <p className="mt-2 text-sm font-medium">
              {isProcessing ? '正在识别成绩单，请稍候...' : '拖拽成绩单图片或 PDF 到此处，或点击选择'}
            </p>
            <p className="mt-1 text-xs text-gray-500">
              支持 PNG、JPG、JPEG、WebP、PDF · 支持直接按 <kbd className="px-1.5 py-0.5 bg-gray-100 rounded text-[10px]">Ctrl+V / ⌘V</kbd> 粘贴截图或文件
            </p>
          </div>
        </div>
      )}

      {isProcessing && (
        <div className="bg-primary-50/60 rounded-xl p-4 border border-primary-100 flex items-center justify-center gap-2 text-sm text-primary-700">
          <svg className="animate-spin h-4 w-4" fill="none" viewBox="0 0 24 24">
            <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
            <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
          </svg>
          <span>正在识别成绩单，识别完成后可直接编辑修正...</span>
        </div>
      )}

      {/* 识别结果可编辑预览 */}
      {recognizedGrades.length > 0 && (
        <div className="bg-white rounded-xl shadow-sm border border-gray-200 overflow-hidden">
          <div className="px-5 py-4 border-b border-gray-200 flex flex-wrap justify-between items-center gap-3">
            <div>
              <h3 className="text-base font-semibold text-gray-900">识别结果（可直接编辑）</h3>
              <p className="text-xs text-gray-500">
                共识别到 {recognizedGrades.length} 门课程，核对无误后确认添加
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <input
                type="text"
                value={semesterLabel}
                onChange={(e) => setSemesterLabel(e.target.value)}
                placeholder="统一学期（如 2026/04）"
                className="px-2.5 py-1.5 text-xs font-mono border border-gray-200 rounded-lg w-40"
              />
              <button
                type="button"
                onClick={handleCancel}
                className="px-3.5 py-1.5 text-xs font-medium text-gray-700 bg-white border border-gray-300 rounded-lg hover:bg-gray-50"
              >
                取消
              </button>
              <button
                type="button"
                onClick={handleConfirm}
                className="px-4 py-1.5 text-xs font-medium text-white bg-primary-600 rounded-lg hover:bg-primary-700"
              >
                确认添加（{recognizedGrades.length}）
              </button>
            </div>
          </div>

          <div className={`p-4 grid grid-cols-1 ${previewImage ? 'md:grid-cols-5' : ''} gap-4`}>
            {previewImage && (
              <div className="md:col-span-2 rounded-lg overflow-hidden border border-gray-200 self-start">
                <img
                  src={previewImage}
                  alt="成绩单预览"
                  className="w-full h-auto"
                />
              </div>
            )}
            <div className={`${previewImage ? 'md:col-span-3' : ''} space-y-2`}>
              {recognizedGrades.map((grade, index) => (
                <div
                  key={index}
                  className="bg-gray-50 rounded-xl p-2.5 flex flex-wrap items-center gap-2"
                >
                  <input
                    type="text"
                    value={grade.courseCode || ''}
                    onChange={(e) =>
                      updateRecognized(index, { courseCode: e.target.value })
                    }
                    placeholder="课号"
                    className="w-24 px-2 py-1 text-xs font-mono bg-white border border-gray-200 rounded-md"
                  />
                  <input
                    type="text"
                    value={grade.courseName}
                    onChange={(e) =>
                      updateRecognized(index, { courseName: e.target.value })
                    }
                    placeholder="课程名称"
                    className="flex-1 min-w-[140px] px-2 py-1 text-xs bg-white border border-gray-200 rounded-md"
                  />
                  <input
                    type="number"
                    min="0.5"
                    max="15"
                    step="0.5"
                    value={grade.credits}
                    onChange={(e) =>
                      updateRecognized(index, {
                        credits: parseFloat(e.target.value) || 0,
                      })
                    }
                    className="w-16 px-2 py-1 text-xs text-center bg-white border border-gray-200 rounded-md"
                  />
                  <select
                    value={GRADE_POINT_MAP[grade.letterGrade]}
                    onChange={(e) =>
                      updateRecognized(index, {
                        letterGrade: gradePointToLetterGrade(parseFloat(e.target.value)),
                      })
                    }
                    className="px-2 py-1 text-xs font-semibold bg-blue-50 text-blue-700 rounded-md border-0"
                  >
                    {ALL_GRADE_POINTS.map((gp) => (
                      <option key={gp} value={gp}>
                        {gp.toFixed(1)}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    onClick={() => removeRecognized(index)}
                    className="text-gray-400 hover:text-red-500 text-xs px-1"
                    title="移除该行"
                  >
                    ✕
                  </button>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
