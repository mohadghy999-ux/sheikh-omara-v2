import crypto from 'node:crypto';
import { GoogleGenAI, ThinkingLevel, Type, type Content, type FunctionDeclaration } from '@google/genai';
import { db, logAudit, logTechnical } from './db.ts';
import { createNotification, markStudentAttendance } from './pointsAndAttendance.ts';
import { getAcademyDateString, hashSecret, normalizePhone } from './security.ts';

function getApiKey(): string | null {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') return null;
  return apiKey;
}

let cachedAi: GoogleGenAI | null = null;
let cachedTtsAi: GoogleGenAI | null = null;

function getAiClient(): GoogleGenAI | null {
  const apiKey = getApiKey();
  if (!apiKey) return null;
  if (!cachedAi) {
    cachedAi = new GoogleGenAI({
      apiKey,
      httpOptions: {
        timeout: 20_000,
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });
  }
  return cachedAi;
}

function getTtsClient(): GoogleGenAI | null {
  const apiKey = getApiKey();
  if (!apiKey) return null;
  if (!cachedTtsAi) {
    // speechMetadata and speechConfig require v1beta (SDK 3.0+ defaults to v1).
    cachedTtsAi = new GoogleGenAI({
      apiKey,
      apiVersion: 'v1beta',
      httpOptions: {
        timeout: 20_000,
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });
  }
  return cachedTtsAi;
}

export interface ExecutedAIAction {
  tool: string;
  label: string;
  ok: boolean;
  summary: string;
}

export interface AIChatHistoryItem {
  role: 'user' | 'assistant';
  text: string;
}

function addDaysToDateStr(dateStr: string, days: number): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr);
  if (!m) {
    return new Date(Date.now() + days * 86400_000).toISOString().slice(0, 10);
  }
  const dt = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + days));
  return dt.toISOString().slice(0, 10);
}

async function resolveStudent(identifier: string | number | undefined) {
  if (identifier === undefined || identifier === null) return null;
  const raw = String(identifier).trim();
  if (!raw) return null;
  if (/^\d+$/.test(raw)) {
    const byId = await db.get<{
      id: number;
      student_code: string;
      full_name: string;
      username: string;
      status: string;
      group_id: number | null;
      is_khatem: number;
    }>("SELECT id, student_code, full_name, username, status, group_id, is_khatem FROM users WHERE id = ? AND role = 'student'", Number(raw));
    if (byId) return byId;
  }
  const exact = await db.get<{
    id: number;
    student_code: string;
    full_name: string;
    username: string;
    status: string;
    group_id: number | null;
    is_khatem: number;
  }>(
    "SELECT id, student_code, full_name, username, status, group_id, is_khatem FROM users WHERE role = 'student' AND (LOWER(student_code) = LOWER(?) OR LOWER(username) = LOWER(?) OR full_name = ?)",
    raw,
    raw,
    raw
  );
  if (exact) return exact;
  return await db.get<{
    id: number;
    student_code: string;
    full_name: string;
    username: string;
    status: string;
    group_id: number | null;
    is_khatem: number;
  }>(
    "SELECT id, student_code, full_name, username, status, group_id, is_khatem FROM users WHERE role = 'student' AND full_name LIKE ? ORDER BY id ASC LIMIT 1",
    `%${raw}%`
  );
}

async function resolveTeacher(identifier: string | number | undefined) {
  if (identifier === undefined || identifier === null) return null;
  const raw = String(identifier).trim();
  if (!raw) return null;
  if (/^\d+$/.test(raw)) {
    const byId = await db.get<{
      id: number;
      full_name: string;
      username: string;
      status: string;
      specialization: string | null;
    }>("SELECT id, full_name, username, status, specialization FROM users WHERE id = ? AND role = 'teacher'", Number(raw));
    if (byId) return byId;
  }
  const exact = await db.get<{
    id: number;
    full_name: string;
    username: string;
    status: string;
    specialization: string | null;
  }>(
    "SELECT id, full_name, username, status, specialization FROM users WHERE role = 'teacher' AND (LOWER(username) = LOWER(?) OR full_name = ?)",
    raw,
    raw
  );
  if (exact) return exact;
  return await db.get<{
    id: number;
    full_name: string;
    username: string;
    status: string;
    specialization: string | null;
  }>(
    "SELECT id, full_name, username, status, specialization FROM users WHERE role = 'teacher' AND full_name LIKE ? ORDER BY id ASC LIMIT 1",
    `%${raw}%`
  );
}

async function resolveGroup(identifier: string | number | undefined) {
  if (identifier === undefined || identifier === null) return null;
  const raw = String(identifier).trim();
  if (!raw) return null;
  if (/^\d+$/.test(raw)) {
    const byId = await db.get<{ id: number; name: string }>('SELECT id, name FROM groups WHERE id = ?', Number(raw));
    if (byId) return byId;
  }
  return await db.get<{ id: number; name: string }>('SELECT id, name FROM groups WHERE name LIKE ? LIMIT 1', `%${raw}%`);
}

async function generateUniqueUsername(prefix: 'tch' | 'std'): Promise<string> {
  for (let i = 0; i < 20; i++) {
    const num = crypto.randomInt(100000, 999999);
    const candidate = `${prefix}_${num}`;
    const exists = await db.get('SELECT id FROM users WHERE username = ?', candidate);
    if (!exists) return candidate;
  }
  return `${prefix}_${Date.now().toString().slice(-6)}`;
}

async function generateUniqueStudentCode(): Promise<string> {
  const row = await db.get<{ c: number }>("SELECT COUNT(*) as c FROM users WHERE role = 'student'");
  const count = Number(row?.c || 0);
  let seq = 1001 + count;
  for (let i = 0; i < 50; i++) {
    const code = `STD-${seq + i}`;
    const exists = await db.get('SELECT id FROM users WHERE student_code = ?', code);
    if (!exists) return code;
  }
  return `STD-${Date.now().toString().slice(-5)}`;
}

const SHEIKH_TOOL_DECLARATIONS: FunctionDeclaration[] = [
  {
    name: 'get_platform_snapshot',
    description: 'جلب أحدث حالة للمنصة: الإعدادات، قائمة الطلاب مع رصيدهم وحضورهم اليوم، قائمة المعلمين، الحلقات، العطلات، وطلبات الجوائز.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        includePendingWirds: {
          type: Type.BOOLEAN,
          description: 'تضمين الأوراد المعلقة (الماضي واللوح) للطلاب',
        },
      },
    },
  },
  {
    name: 'update_platform_settings',
    description: 'تحديث أي من إعدادات المنصة العامة أو إعدادات النقاط أو التسجيل أو الصيانة أو صلاحيات الذكاء الاصطناعي بأمر الشيخ.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        academy_name: { type: Type.STRING, description: 'اسم المنصة' },
        daily_memorization_points: { type: Type.INTEGER, description: 'نقاط الحفظ اليومي' },
        repetition_deduction_points: { type: Type.INTEGER, description: 'خصم التكرار المعتمد' },
        absence_deduction_points: { type: Type.INTEGER, description: 'خصم الغياب المؤكد' },
        student_registration_open: { type: Type.BOOLEAN, description: 'فتح أو إغلاق تسجيل الطلاب الجدد' },
        teacher_registration_open: { type: Type.BOOLEAN, description: 'فتح أو إغلاق تسجيل المعلمين الجدد' },
        ai_enabled: { type: Type.BOOLEAN, description: 'تفعيل أو إيقاف المساعد الذكي' },
        ai_allow_points_modification: { type: Type.BOOLEAN, description: 'السماح بتعديل النقاط عبر المساعد' },
        ai_allow_admin_operations: { type: Type.BOOLEAN, description: 'السماح بالعمليات الإدارية عبر المساعد' },
        ai_system_rules: { type: Type.STRING, description: 'القواعد والتعليمات الموجهة للمساعد الذكي' },
        maintenance_mode: { type: Type.BOOLEAN, description: 'تفعيل أو إيقاف وضع الصيانة' },
      },
    },
  },
  {
    name: 'create_student',
    description: 'إضافة حساب طالب جديد وتفعيله فوراً في المنصة.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        fullName: { type: Type.STRING, description: 'الاسم الكامل للطالب' },
        phone: { type: Type.STRING, description: 'رقم هاتف الطالب أو ولي الأمر' },
        password: { type: Type.STRING, description: 'كلمة المرور (6 أحرف على الأقل)' },
        age: { type: Type.INTEGER, description: 'عمر الطالب' },
        isKhatem: { type: Type.BOOLEAN, description: 'هل الطالب خاتم للقرآن الكريم (ماضي فقط) أم غير خاتم' },
        groupNameOrId: { type: Type.STRING, description: 'اسم الحلقة أو رقمها (اختياري)' },
      },
      required: ['fullName', 'phone', 'password'],
    },
  },
  {
    name: 'update_student',
    description: 'تعديل بيانات طالب أو تفعيله أو إيقافه أو تغيير حالته (خاتم/غير خاتم) أو نقله لحلقة أخرى.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        studentIdentifier: { type: Type.STRING, description: 'اسم الطالب أو كوده (STD-...) أو معرفه الرقمي' },
        fullName: { type: Type.STRING },
        phone: { type: Type.STRING },
        age: { type: Type.INTEGER },
        status: { type: Type.STRING, description: 'active أو suspended' },
        isKhatem: { type: Type.BOOLEAN },
        mustAttend: { type: Type.BOOLEAN },
        groupNameOrId: { type: Type.STRING, description: 'اسم الحلقة أو رقمها، أو none لإزالة الحلقة' },
      },
      required: ['studentIdentifier'],
    },
  },
  {
    name: 'delete_student',
    description: 'حذف حساب طالب نهائياً من المنصة بأمر الشيخ.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        studentIdentifier: { type: Type.STRING, description: 'اسم الطالب أو كوده أو معرفه' },
      },
      required: ['studentIdentifier'],
    },
  },
  {
    name: 'adjust_student_points',
    description: 'إضافة أو خصم نقاط لطالب معين مع تسجيل السبب في دفتر النقاط.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        studentIdentifier: { type: Type.STRING, description: 'اسم الطالب أو كوده أو معرفه' },
        amount: { type: Type.INTEGER, description: 'عدد النقاط (موجب للإضافة، سالب للخصم)' },
        reason: { type: Type.STRING, description: 'سبب التعديل' },
        category: { type: Type.STRING, description: 'reward أو admin_adjustment أو memorization أو repetition_deduction' },
      },
      required: ['studentIdentifier', 'amount', 'reason'],
    },
  },
  {
    name: 'mark_student_attendance',
    description: 'تسجيل أو تصحيح حضور أو غياب أو عذر لطالب (الغياب يخصم 20 نقطة تلقائياً والحضور/بعذر يستردها إن كان مخصوماً).',
    parameters: {
      type: Type.OBJECT,
      properties: {
        studentIdentifier: { type: Type.STRING, description: 'اسم الطالب أو كوده أو معرفه' },
        status: { type: Type.STRING, description: 'present أو absent أو excused' },
        attendanceDate: { type: Type.STRING, description: 'التاريخ YYYY-MM-DD (افتراضياً اليوم الدراسي الحالي)' },
        reason: { type: Type.STRING, description: 'ملاحظة أو سبب (اختياري)' },
      },
      required: ['studentIdentifier', 'status'],
    },
  },
  {
    name: 'assign_student_wird',
    description: 'تحديد ماضي أو لوح جديد لطالب للتسميع (الطالب الخاتم ماضي فقط).',
    parameters: {
      type: Type.OBJECT,
      properties: {
        studentIdentifier: { type: Type.STRING, description: 'اسم الطالب أو كوده أو معرفه' },
        wirdType: { type: Type.STRING, description: 'madi للماضي أو lawh للوح' },
        contentTitle: { type: Type.STRING, description: 'مقدار الماضي أو اللوح (مثال: سورة يس كاملة أو البقرة 1-50)' },
        notes: { type: Type.STRING, description: 'ملاحظات (اختياري)' },
        targetDate: { type: Type.STRING, description: 'موعد التسميع YYYY-MM-DD (افتراضياً غداً)' },
      },
      required: ['studentIdentifier', 'wirdType', 'contentTitle'],
    },
  },
  {
    name: 'grade_student_wird',
    description: 'رصد درجة ورد معلق لطالب (10 أو 9 أو 8 أو 7 أو إعادة).',
    parameters: {
      type: Type.OBJECT,
      properties: {
        studentIdentifier: { type: Type.STRING, description: 'اسم الطالب أو كوده أو معرفه' },
        wirdType: { type: Type.STRING, description: 'madi أو lawh (اختياري لتصفية أحدث ورد معلق)' },
        wirdId: { type: Type.INTEGER, description: 'معرف الورد إن كان معروفاً' },
        grade: { type: Type.STRING, description: '10 أو 9 أو 8 أو 7 أو إعادة' },
      },
      required: ['studentIdentifier', 'grade'],
    },
  },
  {
    name: 'create_teacher',
    description: 'إضافة حساب معلم جديد في المنصة.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        fullName: { type: Type.STRING, description: 'اسم المعلم الكامل' },
        phone: { type: Type.STRING, description: 'رقم الهاتف' },
        password: { type: Type.STRING, description: 'كلمة المرور (6 أحرف على الأقل)' },
        specialization: { type: Type.STRING, description: 'التخصص أو الإجازة' },
        experienceYears: { type: Type.INTEGER, description: 'سنوات الخبرة' },
        activateImmediately: { type: Type.BOOLEAN, description: 'تفعيل المعلم فوراً أم جعله بانتظار الموافقة' },
      },
      required: ['fullName', 'phone', 'password'],
    },
  },
  {
    name: 'update_teacher',
    description: 'اعتماد معلم معلق أو إيقافه أو تفعيله أو تعديل بياناته وتخصصه.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        teacherIdentifier: { type: Type.STRING, description: 'اسم المعلم أو اسم المستخدم (tch_...) أو معرفه، أو all_pending لاعتماد كل المعلقين' },
        status: { type: Type.STRING, description: 'active أو pending أو suspended' },
        fullName: { type: Type.STRING },
        phone: { type: Type.STRING },
        specialization: { type: Type.STRING },
      },
      required: ['teacherIdentifier'],
    },
  },
  {
    name: 'delete_teacher',
    description: 'حذف حساب معلم من المنصة بأمر الشيخ.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        teacherIdentifier: { type: Type.STRING, description: 'اسم المعلم أو اسم المستخدم أو معرفه' },
      },
      required: ['teacherIdentifier'],
    },
  },
  {
    name: 'manage_group',
    description: 'إنشاء أو تعديل أو حذف حلقة قرآنية وتعيين معلم لها.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        action: { type: Type.STRING, description: 'create أو update أو delete' },
        groupIdentifier: { type: Type.STRING, description: 'اسم الحلقة الحالية أو رقمها (عند التعديل أو الحذف)' },
        name: { type: Type.STRING, description: 'اسم الحلقة' },
        teacherIdentifier: { type: Type.STRING, description: 'اسم المعلم أو معرفه (اختياري)' },
        scheduleDays: { type: Type.STRING, description: 'أيام الحلقة مثال: السبت,الإثنين,الأربعاء' },
        dailyTargetPages: { type: Type.NUMBER, description: 'عدد الصفحات اليومي المستهدف' },
      },
      required: ['action'],
    },
  },
  {
    name: 'manage_holiday',
    description: 'إضافة أو حذف عطلة رسمية.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        action: { type: Type.STRING, description: 'add أو delete' },
        holidayDate: { type: Type.STRING, description: 'YYYY-MM-DD' },
        title: { type: Type.STRING, description: 'مسمى العطلة' },
      },
      required: ['action', 'holidayDate'],
    },
  },
  {
    name: 'send_notification',
    description: 'إرسال إشعار فوري للطلاب أو المعلمين أو طالب محدد.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        targetType: { type: Type.STRING, description: 'students أو teachers أو student' },
        studentIdentifier: { type: Type.STRING, description: 'مطلوب إذا كان targetType هو student' },
        title: { type: Type.STRING, description: 'عنوان الإشعار' },
        body: { type: Type.STRING, description: 'نص الإشعار' },
      },
      required: ['targetType', 'title', 'body'],
    },
  },
];

async function executeSheikhTool(
  toolName: string,
  args: Record<string, unknown>,
  actor: { role: 'sheikh' | 'team'; userId?: number | null; label: string }
): Promise<{ result: Record<string, unknown>; actionLog: ExecutedAIAction }> {
  const now = new Date().toISOString();
  const todayAcademy = getAcademyDateString();

  try {
    switch (toolName) {
      case 'get_platform_snapshot': {
        const settings = await db.get('SELECT * FROM platform_settings WHERE id = 1');
        const students = await db.all(
          `SELECT u.id, u.student_code, u.full_name, u.phone, u.username, u.status, u.is_khatem, u.group_id, u.must_attend,
                  g.name as group_name,
                  COALESCE((SELECT SUM(amount) FROM points_transactions pt WHERE pt.student_id = u.id), 0) as points_balance,
                  (SELECT status FROM attendance_records ar WHERE ar.student_id = u.id AND ar.attendance_date = ? LIMIT 1) as today_attendance
           FROM users u
           LEFT JOIN groups g ON g.id = u.group_id
           WHERE u.role = 'student'
           ORDER BY u.id DESC
           LIMIT 100`,
          todayAcademy
        );
        const teachers = await db.all(
          `SELECT id, full_name, phone, username, status, specialization, experience_years
           FROM users WHERE role = 'teacher' ORDER BY id DESC LIMIT 100`
        );
        const groups = await db.all(
          `SELECT g.id, g.name, g.teacher_id, t.full_name as teacher_name, g.schedule_days, g.daily_target_pages
           FROM groups g LEFT JOIN users t ON t.id = g.teacher_id ORDER BY g.id ASC`
        );
        const holidays = await db.all('SELECT id, holiday_date, title FROM official_holidays ORDER BY holiday_date DESC LIMIT 20');
        const pendingWirds = args.includePendingWirds
          ? await db.all(
              `SELECT w.id, w.student_id, u.full_name as student_name, w.wird_type, w.content_title, w.target_date
               FROM student_wirds w JOIN users u ON u.id = w.student_id
               WHERE w.status = 'pending' ORDER BY w.target_date ASC LIMIT 60`
            )
          : [];

        return {
          result: { todayAcademy, settings, students, teachers, groups, holidays, pendingWirds },
          actionLog: { tool: toolName, label: 'قراءة حالة المنصة', ok: true, summary: 'تم جلب أحدث بيانات المنصة والطلاب والمعلمين' },
        };
      }

      case 'update_platform_settings': {
        const current = (await db.get<Record<string, unknown>>('SELECT * FROM platform_settings WHERE id = 1')) || {};
        const toIntFlag = (val: unknown, fallback: unknown) =>
          val === undefined ? Number(fallback ?? 0) : val ? 1 : 0;

        await db.run(
          `UPDATE platform_settings SET
            academy_name = ?,
            daily_memorization_points = ?,
            repetition_deduction_points = ?,
            absence_deduction_points = ?,
            student_registration_open = ?,
            teacher_registration_open = ?,
            ai_enabled = ?,
            ai_allow_points_modification = ?,
            ai_allow_admin_operations = ?,
            ai_system_rules = ?,
            maintenance_mode = ?,
            updated_at = ?
          WHERE id = 1`,
          typeof args.academy_name === 'string' && args.academy_name.trim()
            ? args.academy_name.trim()
            : current.academy_name,
          args.daily_memorization_points !== undefined
            ? Number(args.daily_memorization_points)
            : Number(current.daily_memorization_points ?? 15),
          args.repetition_deduction_points !== undefined
            ? Number(args.repetition_deduction_points)
            : Number(current.repetition_deduction_points ?? 5),
          args.absence_deduction_points !== undefined
            ? Number(args.absence_deduction_points)
            : Number(current.absence_deduction_points ?? 20),
          toIntFlag(args.student_registration_open, current.student_registration_open),
          toIntFlag(args.teacher_registration_open, current.teacher_registration_open),
          toIntFlag(args.ai_enabled, current.ai_enabled),
          toIntFlag(args.ai_allow_points_modification, current.ai_allow_points_modification),
          toIntFlag(args.ai_allow_admin_operations, current.ai_allow_admin_operations),
          typeof args.ai_system_rules === 'string' && args.ai_system_rules.trim()
            ? args.ai_system_rules.trim()
            : current.ai_system_rules,
          toIntFlag(args.maintenance_mode, current.maintenance_mode),
          now
        );

        await logAudit({
          actorType: 'ai',
          actorId: actor.userId ?? null,
          actorLabel: `${actor.label} (أمر للذكاء الاصطناعي)`,
          action: 'ai_updated_platform_settings',
          targetType: 'platform_settings',
          targetId: 1,
          details: JSON.stringify(args),
        });

        const updated = await db.get('SELECT * FROM platform_settings WHERE id = 1');
        return {
          result: { ok: true, settings: updated },
          actionLog: { tool: toolName, label: 'تحديث إعدادات المنصة', ok: true, summary: 'تم تحديث إعدادات المنصة بأمر الشيخ' },
        };
      }

      case 'create_student': {
        const fullName = typeof args.fullName === 'string' ? args.fullName.trim() : '';
        const phone = normalizePhone(String(args.phone || ''));
        const password = typeof args.password === 'string' ? args.password : '';
        if (fullName.length < 3 || phone.length < 7 || password.length < 6) {
          throw new Error('بيانات إنشاء الطالب غير مكتملة (الاسم 3+ أحرف، الهاتف 7+ أرقام، كلمة المرور 6+ أحرف).');
        }
        const group = args.groupNameOrId ? await resolveGroup(String(args.groupNameOrId)) : null;
        const isKhatem = Boolean(args.isKhatem);
        const username = await generateUniqueUsername('std');
        const studentCode = await generateUniqueStudentCode();

        const info = await db.run(
          `INSERT INTO users (
            student_code, role, full_name, phone, username, password_hash, status,
            age, memorization_level, is_khatem, group_id, must_attend, created_at, updated_at
          ) VALUES (?, 'student', ?, ?, ?, ?, 'active', ?, ?, ?, ?, 1, ?, ?)`,
          studentCode,
          fullName,
          phone,
          username,
          hashSecret(password),
          Number(args.age) || 12,
          isKhatem ? 'خاتم للقرآن الكريم' : 'غير خاتم',
          isKhatem ? 1 : 0,
          group ? group.id : null,
          now,
          now
        );

        await logAudit({
          actorType: 'ai',
          actorId: actor.userId ?? null,
          actorLabel: `${actor.label} (أمر للذكاء الاصطناعي)`,
          action: 'ai_created_student',
          targetType: 'student',
          targetId: Number(info.lastInsertRowid),
          details: `${fullName} (${studentCode} · ${username})`,
        });

        return {
          result: { ok: true, id: Number(info.lastInsertRowid), fullName, studentCode, username },
          actionLog: { tool: toolName, label: 'إضافة طالب جديد', ok: true, summary: `تم إضافة الطالب ${fullName} (${studentCode})` },
        };
      }

      case 'update_student': {
        const student = await resolveStudent(String(args.studentIdentifier || ''));
        if (!student) throw new Error('لم يتم العثور على الطالب المطلوب.');

        if (typeof args.status === 'string' && ['active', 'suspended'].includes(args.status)) {
          await db.run('UPDATE users SET status = ?, updated_at = ? WHERE id = ?', args.status, now, student.id);
        }
        if (typeof args.fullName === 'string' && args.fullName.trim().length >= 3) {
          await db.run('UPDATE users SET full_name = ?, updated_at = ? WHERE id = ?', args.fullName.trim(), now, student.id);
        }
        if (typeof args.phone === 'string' && normalizePhone(args.phone).length >= 7) {
          await db.run('UPDATE users SET phone = ?, updated_at = ? WHERE id = ?', normalizePhone(args.phone), now, student.id);
        }
        if (args.age !== undefined && Number(args.age) >= 4) {
          await db.run('UPDATE users SET age = ?, updated_at = ? WHERE id = ?', Number(args.age), now, student.id);
        }
        if (typeof args.isKhatem === 'boolean') {
          await db.run(
            'UPDATE users SET is_khatem = ?, memorization_level = ?, updated_at = ? WHERE id = ?',
            args.isKhatem ? 1 : 0,
            args.isKhatem ? 'خاتم للقرآن الكريم' : 'غير خاتم',
            now,
            student.id
          );
        }
        if (typeof args.mustAttend === 'boolean') {
          await db.run('UPDATE users SET must_attend = ?, updated_at = ? WHERE id = ?', args.mustAttend ? 1 : 0, now, student.id);
        }
        if (args.groupNameOrId !== undefined) {
          if (args.groupNameOrId === 'none' || args.groupNameOrId === '') {
            await db.run('UPDATE users SET group_id = NULL, updated_at = ? WHERE id = ?', now, student.id);
          } else {
            const grp = await resolveGroup(String(args.groupNameOrId));
            if (!grp) throw new Error('الحلقة المطلوبة غير موجودة.');
            await db.run('UPDATE users SET group_id = ?, updated_at = ? WHERE id = ?', grp.id, now, student.id);
          }
        }

        await logAudit({
          actorType: 'ai',
          actorId: actor.userId ?? null,
          actorLabel: `${actor.label} (أمر للذكاء الاصطناعي)`,
          action: 'ai_updated_student',
          targetType: 'student',
          targetId: student.id,
          details: `${student.full_name}: ${JSON.stringify(args)}`,
        });

        return {
          result: { ok: true, studentId: student.id, fullName: student.full_name },
          actionLog: { tool: toolName, label: 'تحديث بيانات طالب', ok: true, summary: `تم تحديث بيانات الطالب ${student.full_name}` },
        };
      }

      case 'delete_student': {
        const student = await resolveStudent(String(args.studentIdentifier || ''));
        if (!student) throw new Error('لم يتم العثور على الطالب المطلوب.');
        await db.run('DELETE FROM users WHERE id = ?', student.id);
        await logAudit({
          actorType: 'ai',
          actorId: actor.userId ?? null,
          actorLabel: `${actor.label} (أمر للذكاء الاصطناعي)`,
          action: 'ai_deleted_student',
          targetType: 'student',
          targetId: student.id,
          details: `حذف الطالب: ${student.full_name}`,
        });
        return {
          result: { ok: true, deletedName: student.full_name },
          actionLog: { tool: toolName, label: 'حذف طالب', ok: true, summary: `تم حذف حساب الطالب ${student.full_name}` },
        };
      }

      case 'adjust_student_points': {
        const student = await resolveStudent(String(args.studentIdentifier || ''));
        if (!student) throw new Error('لم يتم العثور على الطالب المطلوب.');
        const amount = Number(args.amount);
        const reason = typeof args.reason === 'string' && args.reason.trim() ? args.reason.trim() : 'تعديل نقاط بأمر الشيخ';
        if (!Number.isInteger(amount) || amount === 0) throw new Error('قيمة النقاط يجب أن تكون رقماً صحيحاً غير صفري.');
        const allowedCats = ['reward', 'admin_adjustment', 'memorization', 'repetition_deduction'];
        const cat = allowedCats.includes(String(args.category)) ? String(args.category) : 'admin_adjustment';

        await db.run(
          `INSERT INTO points_transactions (
            student_id, category, amount, attendance_date, reference_id, reason,
            created_by_role, created_by_id, created_by_label, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, 'sheikh', ?, ?, ?)`,
          student.id,
          cat,
          amount,
          todayAcademy,
          `ai:${student.id}:${Date.now()}:${crypto.randomInt(1000, 9999)}`,
          reason,
          actor.userId ?? null,
          `${actor.label} (عبر المساعد الذكي)`,
          now
        );

        await createNotification({
          userId: student.id,
          title: amount > 0 ? `إضافة ${amount} نقطة` : `خصم ${Math.abs(amount)} نقطة`,
          body: reason,
          type: amount > 0 ? 'success' : 'warning',
        });

        await logAudit({
          actorType: 'ai',
          actorId: actor.userId ?? null,
          actorLabel: `${actor.label} (أمر للذكاء الاصطناعي)`,
          action: 'ai_adjusted_points',
          targetType: 'student',
          targetId: student.id,
          details: `${student.full_name}: ${amount > 0 ? '+' : ''}${amount} (${reason})`,
        });

        return {
          result: { ok: true, studentName: student.full_name, amount, reason },
          actionLog: {
            tool: toolName,
            label: 'تعديل نقاط طالب',
            ok: true,
            summary: `${amount > 0 ? '+' : ''}${amount} نقطة للطالب ${student.full_name}`,
          },
        };
      }

      case 'mark_student_attendance': {
        const student = await resolveStudent(String(args.studentIdentifier || ''));
        if (!student) throw new Error('لم يتم العثور على الطالب المطلوب.');
        const status = String(args.status) as 'present' | 'absent' | 'excused';
        if (!['present', 'absent', 'excused'].includes(status)) throw new Error('الحالة غير صالحة.');
        const dateStr =
          typeof args.attendanceDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(args.attendanceDate)
            ? args.attendanceDate
            : todayAcademy;
        const result = await markStudentAttendance({
          studentId: student.id,
          attendanceDate: dateStr,
          status,
          reason: typeof args.reason === 'string' ? args.reason.trim() : 'بأمر الشيخ عبر المساعد الذكي',
          recordedByRole: actor.role,
          recordedById: actor.userId ?? null,
          recordedByLabel: `${actor.label} (بالمساعد الذكي)`,
        });
        const statusAr = status === 'present' ? 'حاضر' : status === 'absent' ? 'غائب' : 'بعذر';
        return {
          result: { ok: true, studentName: student.full_name, date: dateStr, ...result },
          actionLog: { tool: toolName, label: 'تسجيل الحضور والغياب', ok: true, summary: `${student.full_name}: ${statusAr} (${dateStr})` },
        };
      }

      case 'assign_student_wird': {
        const student = await resolveStudent(String(args.studentIdentifier || ''));
        if (!student) throw new Error('لم يتم العثور على الطالب المطلوب.');
        const wirdType = args.wirdType === 'lawh' ? 'lawh' : 'madi';
        if (student.is_khatem && wirdType === 'lawh') {
          throw new Error('الطالب خاتم للقرآن الكريم ويُضاف له (ماضي) فقط.');
        }
        const contentTitle = typeof args.contentTitle === 'string' ? args.contentTitle.trim() : '';
        if (!contentTitle) throw new Error('يرجى تحديد مقدار الماضي أو اللوح.');
        const targetDate =
          typeof args.targetDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(args.targetDate)
            ? args.targetDate
            : addDaysToDateStr(todayAcademy, 1);

        const info = await db.run(
          `INSERT INTO student_wirds (
            student_id, wird_type, content_title, notes, target_date, status,
            is_repeat_carryover, parent_wird_id, next_assigned,
            assigned_by_role, assigned_by_id, assigned_by_label, created_at
          ) VALUES (?, ?, ?, ?, ?, 'pending', 0, NULL, 0, ?, ?, ?, ?)`,
          student.id,
          wirdType,
          contentTitle,
          typeof args.notes === 'string' ? args.notes.trim() || null : null,
          targetDate,
          actor.role,
          actor.userId ?? null,
          `${actor.label} (بالمساعد الذكي)`,
          now
        );

        const typeAr = wirdType === 'madi' ? 'ماضي' : 'لوح';
        await createNotification({
          userId: student.id,
          title: 'تم تحديد حفظك الجديد للتسميع',
          body: `${typeAr}: ${contentTitle}`,
          type: 'info',
        });

        await logAudit({
          actorType: 'ai',
          actorId: actor.userId ?? null,
          actorLabel: `${actor.label} (أمر للذكاء الاصطناعي)`,
          action: 'ai_assigned_wird',
          targetType: 'student',
          targetId: student.id,
          details: `${student.full_name}: ${typeAr} - ${contentTitle}`,
        });

        return {
          result: { ok: true, id: Number(info.lastInsertRowid), studentName: student.full_name, wirdType, contentTitle, targetDate },
          actionLog: { tool: toolName, label: 'تحديد ماضي/لوح', ok: true, summary: `${typeAr} للطالب ${student.full_name}: ${contentTitle}` },
        };
      }

      case 'grade_student_wird': {
        const student = await resolveStudent(String(args.studentIdentifier || ''));
        if (!student) throw new Error('لم يتم العثور على الطالب المطلوب.');
        const rawGrade = String(args.grade || '').trim();
        const normalized =
          rawGrade === 'repeat' || rawGrade === 'إعادة'
            ? 'إعادة'
            : ['10', '9', '8', '7'].includes(rawGrade)
            ? rawGrade
            : null;
        if (!normalized) throw new Error('الدرجة يجب أن تكون 10 أو 9 أو 8 أو 7 أو إعادة.');

        let wird: {
          id: number;
          student_id: number;
          wird_type: 'madi' | 'lawh';
          content_title: string;
          notes: string | null;
          target_date: string;
          status: string;
        } | undefined;

        if (args.wirdId) {
          wird = await db.get('SELECT * FROM student_wirds WHERE id = ? AND student_id = ?', Number(args.wirdId), student.id);
        } else if (args.wirdType === 'madi' || args.wirdType === 'lawh') {
          wird = await db.get(
            "SELECT * FROM student_wirds WHERE student_id = ? AND wird_type = ? AND status = 'pending' ORDER BY target_date ASC, id ASC LIMIT 1",
            student.id,
            args.wirdType
          );
        } else {
          wird = await db.get(
            "SELECT * FROM student_wirds WHERE student_id = ? AND status = 'pending' ORDER BY target_date ASC, id ASC LIMIT 1",
            student.id
          );
        }
        if (!wird || wird.status === 'graded') {
          throw new Error('لا يوجد ورد معلق بانتظار التقييم لهذا الطالب.');
        }

        const isRepeat = normalized === 'إعادة';
        const numericScore = isRepeat ? 0 : Number(normalized);
        const nextTargetDate = addDaysToDateStr(wird.target_date >= todayAcademy ? wird.target_date : todayAcademy, 1);
        const typeLabel = wird.wird_type === 'madi' ? 'الماضي' : 'اللوح';
        const settings = await db.get<{ daily_memorization_points: number }>(
          'SELECT daily_memorization_points FROM platform_settings WHERE id = 1'
        );
        const earnedPoints = isRepeat ? 0 : Number(settings?.daily_memorization_points || 15);

        await db.transaction(async (tx) => {
          await tx.run(
            `UPDATE student_wirds
             SET status = 'graded', grade = ?, numeric_score = ?, next_assigned = ?,
                 graded_by_role = ?, graded_by_id = ?, graded_by_label = ?, graded_at = ?
             WHERE id = ?`,
            normalized,
            numericScore,
            isRepeat ? 1 : 0,
            actor.role,
            actor.userId ?? null,
            `${actor.label} (بالمساعد الذكي)`,
            now,
            wird!.id
          );

          if (isRepeat) {
            await tx.run(
              `INSERT INTO student_wirds (
                student_id, wird_type, content_title, notes, target_date, status,
                is_repeat_carryover, parent_wird_id, next_assigned,
                assigned_by_role, assigned_by_id, assigned_by_label, created_at
              ) VALUES (?, ?, ?, ?, ?, 'pending', 1, ?, 0, ?, ?, ?, ?)`,
              student.id,
              wird!.wird_type,
              wird!.content_title,
              wird!.notes,
              nextTargetDate,
              wird!.id,
              actor.role,
              actor.userId ?? null,
              `${actor.label} (بالمساعد الذكي)`,
              now
            );
          } else {
            await tx.run(
              `INSERT INTO memorization_records (
                student_id, group_id, surah_name, ayah_from, ayah_to, pages_count, grade, score,
                repetition_count, notes, recorded_date, recorded_by_role, recorded_by_id, recorded_by_label, created_at
              ) VALUES (?, ?, ?, 1, 1, 1, ?, ?, 0, ?, ?, ?, ?, ?, ?)`,
              student.id,
              student.group_id,
              `${typeLabel}: ${wird!.content_title}`,
              `${numericScore}/10`,
              numericScore * 10,
              wird!.notes || '',
              todayAcademy,
              actor.role,
              actor.userId ?? null,
              `${actor.label} (بالمساعد الذكي)`,
              now
            );

            await tx.run(
              `INSERT INTO points_transactions (
                student_id, category, amount, attendance_date, reference_id, reason,
                created_by_role, created_by_id, created_by_label, created_at
              ) VALUES (?, 'memorization', ?, ?, ?, ?, ?, ?, ?, ?)`,
              student.id,
              earnedPoints,
              todayAcademy,
              `wird:${wird!.id}`,
              `تسميع ${typeLabel} (${wird!.content_title}) — الدرجة ${numericScore}/10`,
              actor.role,
              actor.userId ?? null,
              `${actor.label} (بالمساعد الذكي)`,
              now
            );
          }
        });

        await createNotification({
          userId: student.id,
          title: isRepeat ? `إعادة تسميع ${typeLabel}` : `تقييم ${typeLabel}: ${numericScore}/10`,
          body: isRepeat
            ? `تم رصد (إعادة) في ${typeLabel} "${wird.content_title}" وترحيله لليوم التالي.`
            : `أحسنت! حصلت على ${numericScore}/10 في ${typeLabel} "${wird.content_title}" (+${earnedPoints} نقطة).`,
          type: isRepeat ? 'warning' : 'success',
        });

        await logAudit({
          actorType: 'ai',
          actorId: actor.userId ?? null,
          actorLabel: `${actor.label} (أمر للذكاء الاصطناعي)`,
          action: 'ai_graded_wird',
          targetType: 'student_wird',
          targetId: wird.id,
          details: `${student.full_name} — ${typeLabel}: ${normalized}`,
        });

        return {
          result: { ok: true, studentName: student.full_name, wirdTitle: wird.content_title, grade: normalized },
          actionLog: { tool: toolName, label: 'رصد درجة التسميع', ok: true, summary: `${student.full_name} (${typeLabel}): ${normalized}` },
        };
      }

      case 'create_teacher': {
        const fullName = typeof args.fullName === 'string' ? args.fullName.trim() : '';
        const phone = normalizePhone(String(args.phone || ''));
        const password = typeof args.password === 'string' ? args.password : '';
        if (fullName.length < 3 || phone.length < 7 || password.length < 6) {
          throw new Error('بيانات المعلم غير مكتملة.');
        }
        const username = await generateUniqueUsername('tch');
        const status = args.activateImmediately === false ? 'pending' : 'active';
        const info = await db.run(
          `INSERT INTO users (
            role, full_name, phone, username, password_hash, status,
            specialization, experience_years, created_at, updated_at
          ) VALUES ('teacher', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          fullName,
          phone,
          username,
          hashSecret(password),
          status,
          typeof args.specialization === 'string' && args.specialization.trim() ? args.specialization.trim() : 'تحفيظ وتجويد',
          Number(args.experienceYears) || 1,
          now,
          now
        );

        await logAudit({
          actorType: 'ai',
          actorId: actor.userId ?? null,
          actorLabel: `${actor.label} (أمر للذكاء الاصطناعي)`,
          action: 'ai_created_teacher',
          targetType: 'teacher',
          targetId: Number(info.lastInsertRowid),
          details: `${fullName} (${username})`,
        });

        return {
          result: { ok: true, id: Number(info.lastInsertRowid), fullName, username, status },
          actionLog: { tool: toolName, label: 'إضافة معلم', ok: true, summary: `تم إضافة المعلم ${fullName} (${username})` },
        };
      }

      case 'update_teacher': {
        const ident = String(args.teacherIdentifier || '').trim();
        if (ident === 'all_pending') {
          const info = await db.run(
            "UPDATE users SET status = 'active', updated_at = ? WHERE role = 'teacher' AND status = 'pending'",
            now
          );
          await logAudit({
            actorType: 'ai',
            actorId: actor.userId ?? null,
            actorLabel: `${actor.label} (أمر للذكاء الاصطناعي)`,
            action: 'ai_approved_all_pending_teachers',
            targetType: 'teacher',
            details: `عدد المعتمدين: ${info.changes}`,
          });
          return {
            result: { ok: true, approvedCount: info.changes },
            actionLog: { tool: toolName, label: 'اعتماد المعلمين', ok: true, summary: `تم اعتماد وتفعيل (${info.changes}) معلم معلق` },
          };
        }

        const teacher = await resolveTeacher(ident);
        if (!teacher) throw new Error('لم يتم العثور على المعلم المطلوب.');

        if (typeof args.status === 'string' && ['active', 'pending', 'suspended'].includes(args.status)) {
          await db.run('UPDATE users SET status = ?, updated_at = ? WHERE id = ?', args.status, now, teacher.id);
        }
        if (typeof args.fullName === 'string' && args.fullName.trim().length >= 3) {
          await db.run('UPDATE users SET full_name = ?, updated_at = ? WHERE id = ?', args.fullName.trim(), now, teacher.id);
        }
        if (typeof args.phone === 'string' && normalizePhone(args.phone).length >= 7) {
          await db.run('UPDATE users SET phone = ?, updated_at = ? WHERE id = ?', normalizePhone(args.phone), now, teacher.id);
        }
        if (typeof args.specialization === 'string' && args.specialization.trim()) {
          await db.run('UPDATE users SET specialization = ?, updated_at = ? WHERE id = ?', args.specialization.trim(), now, teacher.id);
        }

        await logAudit({
          actorType: 'ai',
          actorId: actor.userId ?? null,
          actorLabel: `${actor.label} (أمر للذكاء الاصطناعي)`,
          action: 'ai_updated_teacher',
          targetType: 'teacher',
          targetId: teacher.id,
          details: `${teacher.full_name}: ${JSON.stringify(args)}`,
        });

        return {
          result: { ok: true, teacherId: teacher.id, fullName: teacher.full_name },
          actionLog: { tool: toolName, label: 'تحديث بيانات معلم', ok: true, summary: `تم تحديث حالة/بيانات المعلم ${teacher.full_name}` },
        };
      }

      case 'delete_teacher': {
        const teacher = await resolveTeacher(String(args.teacherIdentifier || ''));
        if (!teacher) throw new Error('لم يتم العثور على المعلم المطلوب.');
        await db.run('DELETE FROM users WHERE id = ?', teacher.id);
        await logAudit({
          actorType: 'ai',
          actorId: actor.userId ?? null,
          actorLabel: `${actor.label} (أمر للذكاء الاصطناعي)`,
          action: 'ai_deleted_teacher',
          targetType: 'teacher',
          targetId: teacher.id,
          details: `حذف المعلم: ${teacher.full_name}`,
        });
        return {
          result: { ok: true, deletedName: teacher.full_name },
          actionLog: { tool: toolName, label: 'حذف معلم', ok: true, summary: `تم حذف المعلم ${teacher.full_name}` },
        };
      }

      case 'manage_group': {
        const action = String(args.action || 'create');
        if (action === 'create') {
          const name = typeof args.name === 'string' ? args.name.trim() : '';
          if (!name) throw new Error('يرجى تحديد اسم الحلقة.');
          const teacher = args.teacherIdentifier ? await resolveTeacher(String(args.teacherIdentifier)) : null;
          const info = await db.run(
            `INSERT INTO groups (name, teacher_id, schedule_days, description, daily_target_pages, created_at)
             VALUES (?, ?, ?, '', ?, ?)`,
            name,
            teacher ? teacher.id : null,
            typeof args.scheduleDays === 'string' && args.scheduleDays.trim() ? args.scheduleDays.trim() : 'السبت,الإثنين,الأربعاء',
            Number(args.dailyTargetPages) || 1,
            now
          );
          await logAudit({
            actorType: 'ai',
            actorId: actor.userId ?? null,
            actorLabel: `${actor.label} (أمر للذكاء الاصطناعي)`,
            action: 'ai_created_group',
            targetType: 'group',
            targetId: Number(info.lastInsertRowid),
            details: name,
          });
          return {
            result: { ok: true, id: Number(info.lastInsertRowid), name },
            actionLog: { tool: toolName, label: 'إنشاء حلقة', ok: true, summary: `تم إنشاء حلقة ${name}` },
          };
        }

        const grp = await resolveGroup(String(args.groupIdentifier || args.name || ''));
        if (!grp) throw new Error('لم يتم العثور على الحلقة.');

        if (action === 'delete') {
          await db.run('DELETE FROM groups WHERE id = ?', grp.id);
          return {
            result: { ok: true, deletedGroup: grp.name },
            actionLog: { tool: toolName, label: 'حذف حلقة', ok: true, summary: `تم حذف حلقة ${grp.name}` },
          };
        }

        if (typeof args.name === 'string' && args.name.trim()) {
          await db.run('UPDATE groups SET name = ? WHERE id = ?', args.name.trim(), grp.id);
        }
        if (args.teacherIdentifier) {
          const teacher = await resolveTeacher(String(args.teacherIdentifier));
          if (!teacher) throw new Error('المعلم المحدد غير موجود.');
          await db.run('UPDATE groups SET teacher_id = ? WHERE id = ?', teacher.id, grp.id);
        }
        if (typeof args.scheduleDays === 'string' && args.scheduleDays.trim()) {
          await db.run('UPDATE groups SET schedule_days = ? WHERE id = ?', args.scheduleDays.trim(), grp.id);
        }
        if (args.dailyTargetPages !== undefined) {
          await db.run('UPDATE groups SET daily_target_pages = ? WHERE id = ?', Number(args.dailyTargetPages) || 1, grp.id);
        }
        return {
          result: { ok: true, groupId: grp.id, name: grp.name },
          actionLog: { tool: toolName, label: 'تحديث حلقة', ok: true, summary: `تم تحديث حلقة ${grp.name}` },
        };
      }

      case 'manage_holiday': {
        const action = String(args.action || 'add');
        const holidayDate = String(args.holidayDate || '').trim();
        if (!/^\d{4}-\d{2}-\d{2}$/.test(holidayDate)) throw new Error('صيغة التاريخ يجب أن تكون YYYY-MM-DD.');
        if (action === 'delete') {
          await db.run('DELETE FROM official_holidays WHERE holiday_date = ?', holidayDate);
          return {
            result: { ok: true, holidayDate },
            actionLog: { tool: toolName, label: 'حذف عطلة رسمية', ok: true, summary: `تم حذف عطلة ${holidayDate}` },
          };
        }
        const title = typeof args.title === 'string' && args.title.trim() ? args.title.trim() : 'عطلة رسمية';
        await db.run('INSERT INTO official_holidays (holiday_date, title, created_at) VALUES (?, ?, ?)', holidayDate, title, now);
        return {
          result: { ok: true, holidayDate, title },
          actionLog: { tool: toolName, label: 'إضافة عطلة رسمية', ok: true, summary: `عطلة ${title} (${holidayDate})` },
        };
      }

      case 'send_notification': {
        const targetType = String(args.targetType || 'students');
        const title = typeof args.title === 'string' ? args.title.trim() : '';
        const body = typeof args.body === 'string' ? args.body.trim() : '';
        if (!title || !body) throw new Error('يرجى تحديد عنوان ونص الإشعار.');

        let recipients: Array<{ id: number; role: string }> = [];
        if (targetType === 'student') {
          const st = await resolveStudent(String(args.studentIdentifier || ''));
          if (!st) throw new Error('لم يتم العثور على الطالب المحدد.');
          recipients = [{ id: st.id, role: 'student' }];
        } else if (targetType === 'teachers') {
          recipients = await db.all<{ id: number; role: string }>(
            "SELECT id, role FROM users WHERE role = 'teacher' AND status = 'active'"
          );
        } else {
          recipients = await db.all<{ id: number; role: string }>(
            "SELECT id, role FROM users WHERE role = 'student' AND status = 'active'"
          );
        }

        for (const r of recipients) {
          await createNotification({ userId: r.id, targetRole: r.role, title, body, type: 'info' });
        }

        await logAudit({
          actorType: 'ai',
          actorId: actor.userId ?? null,
          actorLabel: `${actor.label} (أمر للذكاء الاصطناعي)`,
          action: 'ai_sent_notification',
          targetType,
          details: `${title} (${recipients.length})`,
        });

        return {
          result: { ok: true, count: recipients.length },
          actionLog: { tool: toolName, label: 'إرسال إشعار', ok: true, summary: `تم إرسال إشعار إلى ${recipients.length} مستخدم` },
        };
      }

      default:
        throw new Error(`الأداة ${toolName} غير مدعومة.`);
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return {
      result: { ok: false, error: msg },
      actionLog: { tool: toolName, label: toolName, ok: false, summary: msg },
    };
  }
}

export async function transcribeArabicVoice(params: {
  audioBase64: string;
  mimeType: string;
}): Promise<string> {
  const ai = getAiClient();
  if (!ai) {
    throw new Error('خدمة الذكاء الاصطناعي غير متصلة بمفتاح API على الخادم حالياً.');
  }

  try {
    const response = await ai.models.generateContent({
      model: 'gemini-3.5-transcribe',
      contents: {
        parts: [
          {
            inlineData: {
              mimeType: params.mimeType || 'audio/webm',
              data: params.audioBase64,
            },
          },
          {
            text: 'استخرج النص العربي المنطوق في هذا التسجيل بدقة تامة دون أي إضافات أو شرح، مع مراعاة مصطلحات تحفيظ القرآن الكريم (مثل: الماضي، اللوح، التسميع، الغياب، الحضور، النقاط، المعلمين، الطلاب، إعدادات المنصة).',
          },
        ],
      },
    });
    const text = response.text?.trim() || '';
    if (!text) {
      throw new Error('لم يتم التعرف على كلام واضح في التسجيل الصوتي.');
    }
    return text;
  } catch (err) {
    await logTechnical('error', 'gemini_transcribe', 'فشل تحويل الصوت إلى نص', String(err));
    throw new Error(err instanceof Error && err.message.includes('واضح') ? err.message : 'تعذر تحويل الصوت إلى نص حالياً.');
  }
}

function cleanTextForSpeech(text: string): string {
  return text
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/[*_`#>~]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 900);
}

export async function synthesizeArabicSpeech(text: string): Promise<string | null> {
  const ttsAi = getTtsClient();
  if (!ttsAi) return null;

  const spokenText = cleanTextForSpeech(text);
  if (!spokenText) return null;

  try {
    const response = await ttsAi.models.generateContent({
      model: 'gemini-3.8-flash-lite-tts',
      contents: [
        {
          role: 'user',
          parts: [
            {
              text: spokenText,
              speechMetadata: {
                style: 'Warm, respectful, clear Modern Standard Arabic assistant voice',
              },
            },
          ],
        },
      ],
      config: {
        responseModalities: ['AUDIO'],
        speechConfig: {
          voiceConfig: {
            prebuiltVoiceConfig: { voiceName: 'Kore' },
          },
        },
      },
    });

    const base64Audio = response.candidates?.[0]?.content?.parts?.[0]?.inlineData?.data;
    return base64Audio || null;
  } catch (err) {
    await logTechnical('warn', 'gemini_tts', 'تعذر توليد الصوت الردي من النص', String(err));
    return null;
  }
}

export async function askQuranAssistant(params: {
  prompt: string;
  userRole: 'student' | 'teacher' | 'sheikh' | 'team';
  userId?: number | null;
  userLabel: string;
  history?: AIChatHistoryItem[];
}): Promise<{ reply: string; model: string; actionsExecuted: ExecutedAIAction[] }> {
  const settings = await db.get<{
    academy_name: string;
    ai_enabled: number;
    ai_allow_points_modification: number;
    ai_allow_admin_operations: number;
    ai_system_rules: string;
  }>(`
    SELECT academy_name, ai_enabled, ai_allow_points_modification, ai_allow_admin_operations, ai_system_rules
    FROM platform_settings WHERE id = 1
  `);

  if (!settings || (!settings.ai_enabled && params.userRole !== 'sheikh')) {
    throw new Error('المساعد الذكي معطّل حالياً من قِبل إدارة المنصة.');
  }

  const ai = getAiClient();
  if (!ai) {
    throw new Error('خدمة الذكاء الاصطناعي غير متصلة بمفتاح API على الخادم حالياً.');
  }

  const canExecuteSheikhCommands =
    params.userRole === 'sheikh' || (params.userRole === 'team' && Boolean(settings.ai_allow_admin_operations));

  const todayAcademy = getAcademyDateString();
  const permissionRules = canExecuteSheikhCommands
    ? [
        settings.ai_system_rules,
        `أنت الآن المساعد الذكي التنفيذي المعتمد تحت أمر فضيلة الشيخ (${params.userLabel}) مالك «${settings.academy_name}».`,
        `التاريخ الدراسي الحالي بتوقيت القاهرة: ${todayAcademy} (اليوم يتجدد الساعة 3:00 صباحاً).`,
        'لديك صلاحية كاملة بأمر الشيخ لتنفيذ الأوامر الفعلية على إعدادات المنصة كلها والطلاب والمعلمين والحلقات والنقاط والحضور والأوراد (الماضي واللوح) والعطلات والإشعارات عبر الأدوات المتاحة.',
        'عندما يطلب منك الشيخ تعديل أي إعداد أو إدارة طالب أو معلم أو حضور أو نقاط أو ماضي/لوح: نفّذ الأداة فوراً ولا تكتفِ بالكلام، وإذا احتجت معرفة الأسماء أو المعرفات الحالية استدعِ get_platform_snapshot أولاً ثم نفّذ التعديل المطلوب، ثم أكّد للشيخ بإيجاز ووضوح ما تم تنفيذه فعلياً.',
        'تكلم دائماً باللغة العربية الفصحى المبسطة والواضحة والمناسبة للعرض النصي والصوتي.',
      ].join('\n')
    : [
        settings.ai_system_rules,
        'ممنوع منعاً باتاً تعديل نقاط الطلاب أو تنفيذ أي عمليات إدارية على المنصة أو الطلاب أو المعلمين.',
        `أنت تخاطب الآن مستخدماً بصلاحية: ${params.userLabel}. أجب دائماً باللغة العربية الواضحة.`,
      ].join('\n');

  const contents: Content[] = [];
  if (Array.isArray(params.history)) {
    for (const h of params.history.slice(-8)) {
      if (h && typeof h.text === 'string' && h.text.trim()) {
        contents.push({
          role: h.role === 'assistant' ? 'model' : 'user',
          parts: [{ text: h.text.trim() }],
        });
      }
    }
  }
  contents.push({ role: 'user', parts: [{ text: params.prompt }] });

  const actionsExecuted: ExecutedAIAction[] = [];

  try {
    let reply = '';
    const tools = canExecuteSheikhCommands ? [{ functionDeclarations: SHEIKH_TOOL_DECLARATIONS }] : undefined;

    for (let step = 0; step < 6; step++) {
      const response = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents,
        config: {
          systemInstruction: permissionRules,
          ...(tools ? { tools } : {}),
        },
      });

      const candidateContent = response.candidates?.[0]?.content;
      const calls = response.functionCalls;

      if (canExecuteSheikhCommands && calls && calls.length > 0 && candidateContent) {
        contents.push(candidateContent);
        const functionResponseParts = [];
        for (const call of calls) {
          const toolName = call.name || '';
          const toolArgs = (call.args || {}) as Record<string, unknown>;
          const execRes = await executeSheikhTool(toolName, toolArgs, {
            role: params.userRole === 'team' ? 'team' : 'sheikh',
            userId: params.userId,
            label: params.userLabel,
          });
          actionsExecuted.push(execRes.actionLog);
          functionResponseParts.push({
            functionResponse: {
              id: call.id,
              name: toolName,
              response: execRes.result,
            },
          });
        }
        contents.push({ role: 'user', parts: functionResponseParts });
        continue;
      }

      reply = response.text?.trim() || 'تم تنفيذ المطلوب بنجاح.';
      break;
    }

    if (!reply) {
      reply =
        actionsExecuted.length > 0
          ? `تم تنفيذ الإجراءات التالية بأمركم: ${actionsExecuted.map((a) => a.summary).join('، ')}.`
          : 'لم يتم استلام نص من المساعد الذكي.';
    }

    await logAudit({
      actorType: 'ai',
      actorId: params.userId ?? null,
      actorLabel: params.userLabel,
      action: actionsExecuted.length > 0 ? 'ai_command_executed' : 'ai_assistant_query',
      targetType: params.userRole,
      details: `${params.prompt.slice(0, 120)}${
        actionsExecuted.length > 0 ? ` | إجراءات: ${actionsExecuted.map((a) => a.tool).join(',')}` : ''
      }`,
    });

    return { reply, model: 'gemini-4-hydrogen', actionsExecuted };
  } catch (err) {
    await logTechnical('error', 'gemini_ai', 'فشل استدعاء نموذج المساعد الذكي', String(err));
    throw new Error('تعذر الحصول على رد من المساعد الذكي حالياً. يرجى المحاولة لاحقاً.');
  }
}

export type TourSceneKey =
  | 'intro_auth'
  | 'sheikh_security'
  | 'wirds_grading'
  | 'attendance_cron'
  | 'points_rewards'
  | 'ai_voice_control'
  | 'community_support'
  | 'team_database_lock';

export type TourFocusRole = 'all' | 'sheikh_teacher' | 'student' | 'team';

export interface PlatformTourScene {
  id: string;
  sceneKey: TourSceneKey;
  title: string;
  badge: string;
  summaryPoints: string[];
  narration: string;
  durationHintSec: number;
}

export interface PlatformTourScript {
  title: string;
  subtitle: string;
  focusRole: TourFocusRole;
  model: string;
  scriptSource?: 'gemini_live' | 'curated_fallback';
  modelNotice?: string | null;
  scenes: PlatformTourScene[];
}

const VALID_SCENE_KEYS: TourSceneKey[] = [
  'intro_auth',
  'sheikh_security',
  'wirds_grading',
  'attendance_cron',
  'points_rewards',
  'ai_voice_control',
  'community_support',
  'team_database_lock',
];

function buildCuratedPlatformTourScript(
  academyName: string,
  focusRole: TourFocusRole
): PlatformTourScript {
  const allScenes: PlatformTourScene[] = [
    {
      id: 'scene_1_intro_auth',
      sceneKey: 'intro_auth',
      title: 'بوابة الدخول وتعدد الحسابات وتطبيق الموبايل',
      badge: 'بوابة الدخول',
      summaryPoints: [
        'دخول مستقل للطالب والمعلم والشيخ وفريق التطوير',
        'ربط حتى 3 حسابات طلاب على نفس الجهاز والتبديل الفوري',
        'دعم التثبيت كتطبيق PWA متجاوب على الهاتف والحاسوب',
      ],
      narration:
        'أهلاً بكم في منصة تحفيظ القرآن الكريم. تبدأ التجربة من بوابة الدخول الموحدة التي توفر أربع بوابات مستقلة للطالب والمعلم وفضيلة الشيخ وفريق التطوير. كما يمكن لولي الأمر ربط حتى ثلاثة حسابات طلاب على نفس الجهاز والتبديل بينها فوراً وتثبيت المنصة كتطبيق على الهاتف.',
      durationHintSec: 15,
    },
    {
      id: 'scene_2_sheikh_security',
      sceneKey: 'sheikh_security',
      title: 'لوحة الشيخ المالك وحماية الصلاحيات',
      badge: 'القيادة والأمان',
      summaryPoints: [
        'ملكية حصرية محمية بالكامل لفضيلة الشيخ المالك',
        'منع أي تعديل أو حذف لحساب الشيخ من أي طرف',
        'تدوير رمز دخول فريق التطوير والتحكم بفتح التسجيل',
      ],
      narration:
        'في لوحة المشرف العام يمتلك فضيلة الشيخ السيطرة الكاملة على المنصة، مع حماية تقنية تمنع أي جهة أخرى من تعديل حسابه أو حذفه. ويمكن للشيخ إدارة فتح وغلق تسجيل الطلاب والمعلمين وتدوير رمز فريق التطوير في أي وقت.',
      durationHintSec: 14,
    },
    {
      id: 'scene_3_wirds_grading',
      sceneKey: 'wirds_grading',
      title: 'شريط الطلاب والتسميع والماضي واللوح',
      badge: 'التسميع اليومي',
      summaryPoints: [
        'الضغط على أي طالب لفتح بطاقة التسميع الفورية',
        'تحديد الماضي واللوح ورصد الدرجات من 10 إلى 7 أو إعادة',
        'الترحيل التلقائي لليوم التالي عند اختيار إعادة',
      ],
      narration:
        'يستطيع الشيخ والمعلم الدخول من شريط الطلاب مباشرة لتحديد مقدار الماضي واللوح لكل طالب ورصد درجته من عشرة إلى سبعة أو اختيار إعادة، حيث يتم ترحيل المقرر تلقائياً لليوم التالي مع مراعاة الطالب الخاتم بالماضي فقط.',
      durationHintSec: 15,
    },
    {
      id: 'scene_4_attendance_cron',
      sceneKey: 'attendance_cron',
      title: 'نظام الحضور والغياب وتجدد اليوم 3 صباحاً',
      badge: 'الحضور والغياب',
      summaryPoints: [
        'تجدد اليوم الدراسي تلقائياً الساعة 3:00 صباحاً بتوقيت القاهرة',
        'تحديد حاضر أو غائب أو بعذر مباشرة من شريط الطالب',
        'خصم 20 نقطة عند الغياب واستردادها تلقائياً عند التصحيح',
      ],
      narration:
        'تعتمد المنصة على توقيت القاهرة في تجديد اليوم الدراسي تلقائياً كل يوم الساعة الثالثة صباحاً. ومن شريط اسم الطالب يتم تسجيل الحضور أو الغياب أو العذر، مع خصم عشرين نقطة تلقائياً عند الغياب واستردادها بالمعاملة العكسية عند تصحيح الحالة.',
      durationHintSec: 16,
    },
    {
      id: 'scene_5_points_rewards',
      sceneKey: 'points_rewards',
      title: 'نظام النقاط والمكافآت وتنظيم الحلقات',
      badge: 'التحفيز والحلقات',
      summaryPoints: [
        'نقاط الحفظ اليومي مع خصم التكرار بشفافية كاملة',
        'كتالوج الجوائز وطلبات الاستبدال الموثقة للطلاب',
        'إدارة الحلقات القرآنية واعتماد حسابات المعلمين',
      ],
      narration:
        'يحصل كل طالب على سجل شفاف للنقاط يجمع نقاط الحفظ اليومي والمكافآت ويحسب خصم التكرار بدقة، مع كتالوج جوائز لتحفيز الطلاب وتقديم طلبات المكافآت، إلى جانب تنظيم الحلقات واعتماد المعلمين الجدد.',
      durationHintSec: 14,
    },
    {
      id: 'scene_6_ai_voice_control',
      sceneKey: 'ai_voice_control',
      title: 'المساعد الصوتي الذكي والأوامر المباشرة',
      badge: 'الذكاء الاصطناعي',
      summaryPoints: [
        'محادثة صوتية باللغة العربية وقراءة الرد صوتياً',
        'تنفيذ أوامر الشيخ مباشرة على الطلاب والمعلمين',
        'ضبط إعدادات المنصة والنقاط والحضور بالأمر الصوتي',
      ],
      narration:
        'يدعم المساعد الذكي التحدث الصوتي المباشر باللغة العربية، كما ينفذ أوامر فضيلة الشيخ فعلياً على المنصة كلها مثل تعديل الإعدادات وإدارة الطلاب والمعلمين والحضور والدرجات، ثم يرد بالصوت العربي الواضح.',
      durationHintSec: 14,
    },
    {
      id: 'scene_7_community_support',
      sceneKey: 'community_support',
      title: 'جروب المنصة الجماعي والدعم الفني الداخلي',
      badge: 'التواصل والدعم',
      summaryPoints: [
        'جروب جماعي فوري مع مشاركة الصور والتفاعل المباشر',
        'تذاكر دعم فني بين الطالب وفريق التطوير بالصور',
        'معاينة إدارية موثقة لحل مشكلات الحسابات',
      ],
      narration:
        'للتواصل السريع تضم المنصة جروب المنصة الجماعي لجميع الأعضاء مع إرسال الصور، إضافة إلى نظام تذاكر الدعم الفني الداخلي الذي يربط الطالب بفريق التطوير لحل أي مشكلة أو معاينة الحساب بتوثيق كامل في سجل التدقيق.',
      durationHintSec: 14,
    },
    {
      id: 'scene_8_team_database_lock',
      sceneKey: 'team_database_lock',
      title: 'لوحة فريق التطوير والحفظ السحابي وقفل التحديثات',
      badge: 'البنية والأمان',
      summaryPoints: [
        'حفظ دائم على قاعدة بيانات PostgreSQL السحابية',
        'تشخيص الأعطال وفحص سلامة البيانات وسجل التدقيق',
        'زر قفل المنصة مؤقتاً وقت التحديثات لحين انتهاء الصيانة',
      ],
      narration:
        'وتختص لوحة فريق التطوير بأدوات التشغيل الدائم عبر قاعدة بيانات سحابية تحفظ جميع البيانات باستمرار، مع أدوات تشخيص الأعطال وسجل التدقيق وزر قفل المنصة الذي يغلق الدخول مؤقتاً وقت التحديثات حتى يعيد الفريق فتحها.',
      durationHintSec: 15,
    },
  ];

  const selected =
    focusRole === 'sheikh_teacher'
      ? [allScenes[1], allScenes[2], allScenes[3], allScenes[4], allScenes[5], allScenes[6]]
      : focusRole === 'student'
      ? [allScenes[0], allScenes[2], allScenes[3], allScenes[4], allScenes[5], allScenes[6]]
      : focusRole === 'team'
      ? [allScenes[0], allScenes[1], allScenes[5], allScenes[6], allScenes[7]]
      : allScenes;

  return {
    title: `فيديو الشرح التفاعلي — ${academyName}`,
    subtitle: 'جولة مرئية ومسموعة بالذكاء الاصطناعي في جميع أقسام المنصة',
    focusRole,
    model: 'gemini-3.8-flash-lite-tts',
    scriptSource: 'curated_fallback',
    modelNotice:
      'تم عرض السيناريو الإرشادي المعتمد مع التعليق الصوتي بالذكاء الاصطناعي نظراً لازدحام خادم النصوص مؤقتاً.',
    scenes: selected,
  };
}

const tourAudioCache = new Map<string, string>();

export async function generatePlatformTourScript(params: {
  focusRole?: TourFocusRole;
}): Promise<PlatformTourScript> {
  const ai = getAiClient();
  if (!ai) {
    throw new Error('خدمة الذكاء الاصطناعي غير متصلة بمفتاح API على الخادم حالياً.');
  }

  const settings = await db.get<{ academy_name: string }>(
    'SELECT academy_name FROM platform_settings WHERE id = 1'
  );
  const academyName =
    settings?.academy_name || 'منصة مكتب الشيخ محمد عمارة السعدني لتحفيظ القرآن الكريم';

  const focusRole: TourFocusRole =
    params.focusRole && ['all', 'sheikh_teacher', 'student', 'team'].includes(params.focusRole)
      ? params.focusRole
      : 'all';

  const focusInstruction =
    focusRole === 'sheikh_teacher'
      ? 'ركّز بشكل خاص على تجربة فضيلة الشيخ المالك والمعلمين: التسميع، الماضي واللوح، الحضور، الإعدادات، والمساعد الصوتي التنفيذي، في 6 مشاهد متسلسلة.'
      : focusRole === 'student'
      ? 'ركّز بشكل خاص على تجربة الطالب وولي الأمر: تعدد الحسابات على نفس الجهاز، متابعة الماضي واللوح، النقاط والمكافآت، جروب المنصة، والدعم الفني، في 6 مشاهد واضحة.'
      : focusRole === 'team'
      ? 'ركّز بشكل خاص على أدوات فريق التطوير: حفظ البيانات الدائم بـ PostgreSQL على السحابة، سجل التدقيق والتشخيص، معاينة حساب الطالب، وزر قفل المنصة وقت التحديثات، في 6 مشاهد.'
      : 'قدّم جولة شاملة تغطي جميع أجزاء المنصة الثمانية دون استثناء، بترتيب منطقي ومشاهد متكاملة.';

  const systemPrompt = [
    `أنت مخرج ومقدم فيديو تعريفي احترافي لـ «${academyName}».`,
    'مهمتك كتابة سيناريو فيديو مرئي ومسموع باللغة العربية الفصحى الواضحة والسلسة يشرح كل جزء من المنصة بدقة تامة دون اختلاق ميزات غير موجودة.',
    focusInstruction,
    'الحقائق الدقيقة للمنصة التي يجب الالتزام بها في الشرح:',
    '1) intro_auth: بوابة الدخول بأربع صلاحيات (طالب بكود STD أو اسم المستخدم، معلم tch_، الشيخ المالك بالاسم والهاتف وكلمة المرور، وفريق التطوير برمز الدخول)، مع دعم ربط حتى 3 حسابات طلاب على نفس الجهاز للتبديل الفوري وتثبيت المنصة كتطبيق PWA.',
    '2) sheikh_security: لوحة الشيخ المالك والأمان؛ حساب المالك محمي بالكامل من التعديل أو الحذف من أي طرف، مع إمكانية تدوير رمز دخول فريق التطوير وإدارة فتح وغلق التسجيل.',
    '3) wirds_grading: شريط الطلاب التفاعلي للتسميع؛ يفتح الشيخ أو المعلم أي طالب لتحديد الماضي واللوح ورصد الدرجات (10، 9، 8، 7، أو إعادة)، وعند اختيار إعادة يترحل الورد تلقائياً لليوم التالي، والطالب الخاتم يظهر له الماضي فقط.',
    '4) attendance_cron: الحضور والغياب الذكي؛ يتجدد اليوم الدراسي تلقائياً الساعة 3:00 صباحاً بتوقيت القاهرة، ويمكن تحديد الحضور أو الغياب أو العذر من شريط اسم الطالب مباشرة، ويُخصم 20 نقطة عند الغياب وتُسترد تلقائياً بمعاملة عكسية عند تصحيح الحالة.',
    '5) points_rewards: نظام النقاط والمكافآت والحلقات؛ احتساب نقاط الحفظ اليومي وخصم التكرار، دفتر معاملات شفاف لكل طالب، كتالوج الجوائز وطلبات الاستبدال، وتنظيم الحلقات القرآنية واعتماد المعلمين.',
    '6) ai_voice_control: المساعد الصوتي الذكي بالذكاء الاصطناعي؛ يدعم التحدث الصوتي المباشر بالعربية والرد الصوتي المسموع، وبأمر الشيخ ينفذ الإجراءات فعلياً على إعدادات المنصة والطلاب والمعلمين والنقاط والحضور والأوراد.',
    '7) community_support: جروب المنصة الجماعي المباشر مع إرسال الصور، وتذاكر الدعم الفني بين الطالب وفريق التطوير مع ميزة المعاينة الإدارية لحساب الطالب الموثقة في سجل التدقيق.',
    '8) team_database_lock: لوحة فريق التطوير؛ الحفظ الدائم للبيانات على PostgreSQL للعمل الكامل على Vercel Serverless، تشخيص الأعطال، وزر قفل المنصة وقت التحديثات الذي يغلق الوصول مؤقتاً لحين انتهاء الصيانة.',
    'شروط الصياغة الصوتية لكل مشهد (narration): 40 إلى 60 كلمة عربية مضبوطة وسهلة النطق، بلا رموز تنسيق أو إيموجي، وsummaryPoints تحتوي 3 نقاط مختصرة جداً للعرض البصري داخل الفيديو.',
  ].join('\n');

  try {
    const candidateModels = ['gemini-4-hydrogen', 'gemini-3.1-flash-lite'] as const;
    let usedModel: string = candidateModels[0];
    let rawText = '';
    let lastModelErr: unknown = null;

    for (const candidateModel of candidateModels) {
      try {
        const response = await ai.models.generateContent({
          model: candidateModel,
          contents: [
            {
              role: 'user',
              parts: [
                {
                  text:
                    focusRole === 'all'
                      ? 'أنشئ سيناريو فيديو متكامل من 8 مشاهد يشرح كل جزء من المنصة بوضوح واحترافية.'
                      : `أنشئ سيناريو فيديو من 6 مشاهد مخصص حسب التركيز (${focusRole}) يشرح أجزاء المنصة المرتبطة به بوضوح واحترافية.`,
                },
              ],
            },
          ],
          config: {
            systemInstruction: systemPrompt,
            thinkingConfig:
              candidateModel === 'gemini-4-hydrogen'
                ? { thinkingLevel: ThinkingLevel.LOW }
                : undefined,
            responseMimeType: 'application/json',
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                title: { type: Type.STRING },
                subtitle: { type: Type.STRING },
                scenes: {
                  type: Type.ARRAY,
                  items: {
                    type: Type.OBJECT,
                    properties: {
                      sceneKey: {
                        type: Type.STRING,
                        enum: VALID_SCENE_KEYS,
                      },
                      title: { type: Type.STRING },
                      badge: { type: Type.STRING },
                      summaryPoints: {
                        type: Type.ARRAY,
                        items: { type: Type.STRING },
                      },
                      narration: { type: Type.STRING },
                      durationHintSec: { type: Type.INTEGER },
                    },
                    required: ['sceneKey', 'title', 'badge', 'summaryPoints', 'narration', 'durationHintSec'],
                  },
                },
              },
              required: ['title', 'subtitle', 'scenes'],
            },
          },
        });
        rawText = response.text?.trim() || '';
        if (rawText) {
          usedModel = candidateModel;
          break;
        }
      } catch (modelErr) {
        lastModelErr = modelErr;
      }
    }

    if (!rawText) {
      throw lastModelErr || new Error('لم يُرجع الذكاء الاصطناعي نصاً.');
    }

    const parsed = JSON.parse(rawText) as {
      title?: string;
      subtitle?: string;
      scenes?: Array<Partial<PlatformTourScene>>;
    };

    if (!Array.isArray(parsed.scenes) || parsed.scenes.length === 0) {
      throw new Error('لم يُرجع الذكاء الاصطناعي مشاهد صالحة للفيديو.');
    }

    const sanitizedScenes: PlatformTourScene[] = parsed.scenes.slice(0, 10).map((s, idx) => {
      const key =
        s.sceneKey && VALID_SCENE_KEYS.includes(s.sceneKey as TourSceneKey)
          ? (s.sceneKey as TourSceneKey)
          : VALID_SCENE_KEYS[idx % VALID_SCENE_KEYS.length];
      const narration =
        typeof s.narration === 'string' && s.narration.trim()
          ? cleanTextForSpeech(s.narration)
          : 'شرح تفصيلي لجزء من أجزاء منصة تحفيظ القرآن الكريم.';
      const points = Array.isArray(s.summaryPoints)
        ? s.summaryPoints
            .filter((p): p is string => typeof p === 'string' && p.trim().length > 0)
            .map((p) => p.trim().slice(0, 85))
            .slice(0, 4)
        : [];

      return {
        id: `scene_${idx + 1}_${key}`,
        sceneKey: key,
        title: typeof s.title === 'string' && s.title.trim() ? s.title.trim().slice(0, 80) : `المشهد ${idx + 1}`,
        badge: typeof s.badge === 'string' && s.badge.trim() ? s.badge.trim().slice(0, 40) : `الجزء ${idx + 1}`,
        summaryPoints: points.length > 0 ? points : ['شرح عملي للواجهة والصلاحيات'],
        narration,
        durationHintSec: Math.max(8, Math.min(35, Number(s.durationHintSec) || 14)),
      };
    });

    return {
      title:
        typeof parsed.title === 'string' && parsed.title.trim()
          ? parsed.title.trim()
          : `فيديو الشرح التفاعلي — ${academyName}`,
      subtitle:
        typeof parsed.subtitle === 'string' && parsed.subtitle.trim()
          ? parsed.subtitle.trim()
          : 'جولة مرئية ومسموعة بالذكاء الاصطناعي في جميع أقسام المنصة',
      focusRole,
      model: usedModel,
      scriptSource: 'gemini_live',
      modelNotice: null,
      scenes: sanitizedScenes,
    };
  } catch (err) {
    const errText = String(err);
    await logTechnical('warn', 'gemini_tour_video', 'استخدام السيناريو الإرشادي المعتمد مع التعليق الصوتي الذكي', errText);
    if (/503|UNAVAILABLE|429|RESOURCE_EXHAUSTED|high demand|timeout|aborted/i.test(errText)) {
      return buildCuratedPlatformTourScript(academyName, focusRole);
    }
    throw new Error('تعذر توليد سيناريو الفيديو بالذكاء الاصطناعي حالياً. يرجى المحاولة مرة أخرى.');
  }
}

export async function synthesizeTourSceneAudio(text: string): Promise<string> {
  const ttsAi = getTtsClient();
  if (!ttsAi) {
    throw new Error('خدمة التعليق الصوتي بالذكاء الاصطناعي غير متصلة بمفتاح API على الخادم.');
  }
  const cleaned = cleanTextForSpeech(text);
  if (!cleaned) {
    throw new Error('نص التعليق الصوتي فارغ.');
  }
  const cacheKey = crypto.createHash('sha256').update(cleaned).digest('hex');
  const cached = tourAudioCache.get(cacheKey);
  if (cached) {
    return cached;
  }

  const audioBase64 = await synthesizeArabicSpeech(cleaned);
  if (!audioBase64) {
    throw new Error('تعذر توليد التعليق الصوتي لهذا المشهد حالياً.');
  }

  if (tourAudioCache.size >= 80) {
    const firstKey = tourAudioCache.keys().next().value;
    if (firstKey) tourAudioCache.delete(firstKey);
  }
  tourAudioCache.set(cacheKey, audioBase64);
  return audioBase64;
}

