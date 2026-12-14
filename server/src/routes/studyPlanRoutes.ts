import { Router, Request, Response } from 'express';
import multer from 'multer';
import { StudyPlanParserService } from '../services/studyPlanParserService.js';

const router = Router();
export const studyPlanParserService = new StudyPlanParserService();

const ALLOWED_EXTENSIONS = new Set([
  'pdf',
  'doc',
  'docx',
  'xlsx',
  'xls',
  'csv',
  'json',
  'txt',
  'tsv',
  'png',
  'jpg',
  'jpeg',
  'webp',
  'bmp',
  'gif',
  'tif',
  'tiff',
]);

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 15 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    const ext = file.originalname.toLowerCase().split('.').pop() || '';
    if (file.mimetype.startsWith('image/') || ALLOWED_EXTENSIONS.has(ext)) {
      cb(null, true);
    } else {
      cb(
        new Error(
          '不支持的文件格式。支持 PDF、DOC/DOCX、XLSX/CSV、JSON 及常见图片格式（PNG/JPG/WebP 等）'
        )
      );
    }
  },
});

/**
 * POST /api/v1/study-plan/parse-file
 * 上传文件解析培养方案（支持 PDF / Word / Excel / CSV / JSON / 各类图片）
 */
router.post('/parse-file', (req: Request, res: Response) => {
  upload.single('file')(req, res, async (uploadErr) => {
    if (uploadErr) {
      res.status(400).json({
        success: false,
        error: uploadErr instanceof Error ? uploadErr.message : '文件上传失败',
      });
      return;
    }

    try {
      if (!req.file) {
        res.status(400).json({
          success: false,
          error: '请选择要上传的 Study Plan 文件',
        });
        return;
      }

      // multer 对非 ASCII 文件名默认 latin1 解码，尽量恢复 UTF-8
      const originalName = Buffer.from(req.file.originalname, 'latin1').toString('utf8');

      const result = await studyPlanParserService.parseFile({
        buffer: req.file.buffer,
        originalName,
        mimeType: req.file.mimetype,
      });

      res.json({
        success: true,
        data: result,
      });
    } catch (error) {
      res.status(422).json({
        success: false,
        error: error instanceof Error ? error.message : '培养方案解析失败',
      });
    }
  });
});

/**
 * POST /api/v1/study-plan/parse-text
 * 粘贴文本解析培养方案（支持 JSON、Excel/Word 复制的表格文本、自由文本行）
 */
router.post('/parse-text', async (req: Request, res: Response) => {
  try {
    const { text, sourceName } = req.body as {
      text?: string;
      sourceName?: string;
    };

    if (!text || !text.trim()) {
      res.status(400).json({
        success: false,
        error: '请粘贴培养方案内容',
      });
      return;
    }

    const result = await studyPlanParserService.parseText(text, sourceName);
    res.json({
      success: true,
      data: result,
    });
  } catch (error) {
    res.status(422).json({
      success: false,
      error: error instanceof Error ? error.message : '培养方案解析失败',
    });
  }
});

export default router;
