import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Captions,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Download,
  Film,
  Loader2,
  Pause,
  Play,
  RefreshCw,
  Sparkles,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { apiRequest } from '../lib/api';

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

interface PlatformTourVideoModalProps {
  open: boolean;
  initialFocusRole?: TourFocusRole;
  onClose: () => void;
}

const FOCUS_OPTIONS: Array<{ id: TourFocusRole; label: string }> = [
  { id: 'all', label: 'شامل لكل أجزاء المنصة' },
  { id: 'sheikh_teacher', label: 'دليل الشيخ والمعلم' },
  { id: 'student', label: 'دليل الطالب' },
  { id: 'team', label: 'أدوات فريق التطوير' },
];

const CANVAS_W = 1280;
const CANVAS_H = 720;

function base64ToUint8Array(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
  ctx.lineTo(x + radius, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
}

function wrapArabicLines(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number
): string[] {
  const words = text.trim().split(/\s+/);
  const lines: string[] = [];
  let current = '';
  for (const word of words) {
    const test = current ? `${current} ${word}` : word;
    if (ctx.measureText(test).width <= maxWidth) {
      current = test;
    } else {
      if (current) lines.push(current);
      current = word;
    }
  }
  if (current) lines.push(current);
  return lines;
}

function getScenePalette(sceneKey: TourSceneKey) {
  switch (sceneKey) {
    case 'intro_auth':
      return { accent: '#0284C7', soft: '#E0F2FE', dark: '#0369A1', label: 'بوابة الدخول' };
    case 'sheikh_security':
      return { accent: '#059669', soft: '#D1FAE5', dark: '#047857', label: 'لوحة الشيخ والأمان' };
    case 'wirds_grading':
      return { accent: '#0EA5E9', soft: '#E0F2FE', dark: '#0284C7', label: 'التسميع والماضي واللوح' };
    case 'attendance_cron':
      return { accent: '#D97706', soft: '#FEF3C7', dark: '#B45309', label: 'الحضور وتجدد ٣ صباحاً' };
    case 'points_rewards':
      return { accent: '#7C3AED', soft: '#EDE9FE', dark: '#6D28D9', label: 'النقاط والمكافآت' };
    case 'ai_voice_control':
      return { accent: '#0891B2', soft: '#CFFAFE', dark: '#0E7490', label: 'المساعد الصوتي الذكي' };
    case 'community_support':
      return { accent: '#16A34A', soft: '#DCFCE7', dark: '#15803D', label: 'الجروب والدعم الفني' };
    case 'team_database_lock':
      return { accent: '#E11D48', soft: '#FFE4E6', dark: '#BE123C', label: 'فريق التطوير والقفل' };
  }
}

function drawSceneVisualDiagram(
  ctx: CanvasRenderingContext2D,
  scene: PlatformTourScene,
  tSec: number,
  isSpeaking: boolean
) {
  const palette = getScenePalette(scene.sceneKey);
  const pulse = 0.5 + 0.5 * Math.sin(tSec * 2.8);
  const stageX = 64;
  const stageY = 178;
  const stageW = 550;
  const stageH = 380;

  // Main UI Diagram Frame on Left Side (RTL visual stage)
  ctx.save();
  drawRoundedRect(ctx, stageX, stageY, stageW, stageH, 24);
  ctx.fillStyle = '#0F172A';
  ctx.fill();
  ctx.lineWidth = 2;
  ctx.strokeStyle = 'rgba(148, 163, 184, 0.28)';
  ctx.stroke();

  // Top mock window bar
  drawRoundedRect(ctx, stageX + 18, stageY + 18, stageW - 36, 40, 12);
  ctx.fillStyle = 'rgba(30, 41, 59, 0.9)';
  ctx.fill();

  ctx.direction = 'rtl';
  ctx.textAlign = 'right';
  ctx.font = '700 17px Cairo, sans-serif';
  ctx.fillStyle = '#E2E8F0';
  ctx.fillText(palette.label, stageX + stageW - 34, stageY + 44);

  // Accent indicator dot inside window bar
  ctx.beginPath();
  ctx.arc(stageX + 42, stageY + 38, 6, 0, Math.PI * 2);
  ctx.fillStyle = palette.accent;
  ctx.fill();

  const innerX = stageX + 24;
  const innerY = stageY + 76;
  const innerW = stageW - 48;

  if (scene.sceneKey === 'intro_auth') {
    const roles = [
      { title: 'الطالب', desc: 'كود STD + 3 حسابات', active: Math.floor(tSec) % 4 === 0 },
      { title: 'المعلم', desc: 'حلقات وتسميع يومي', active: Math.floor(tSec) % 4 === 1 },
      { title: 'الشيخ المالك', desc: 'إدارة شاملة ومحمية', active: Math.floor(tSec) % 4 === 2 },
      { title: 'فريق التطوير', desc: 'صيانة وقواعد بيانات', active: Math.floor(tSec) % 4 === 3 },
    ];
    roles.forEach((r, idx) => {
      const col = idx % 2;
      const row = Math.floor(idx / 2);
      const cw = (innerW - 16) / 2;
      const ch = 104;
      const cx = innerX + col * (cw + 16);
      const cy = innerY + row * (ch + 16);
      drawRoundedRect(ctx, cx, cy, cw, ch, 16);
      ctx.fillStyle = r.active ? 'rgba(2, 132, 199, 0.25)' : 'rgba(30, 41, 59, 0.72)';
      ctx.fill();
      ctx.lineWidth = r.active ? 2 : 1;
      ctx.strokeStyle = r.active ? '#38BDF8' : 'rgba(148,163,184,0.22)';
      ctx.stroke();

      ctx.font = '800 21px Cairo, sans-serif';
      ctx.fillStyle = '#FFFFFF';
      ctx.fillText(r.title, cx + cw - 18, cy + 44);
      ctx.font = '500 15px Cairo, sans-serif';
      ctx.fillStyle = '#94A3B8';
      ctx.fillText(r.desc, cx + cw - 18, cy + 78);
    });

    drawRoundedRect(ctx, innerX, innerY + 236, innerW, 44, 12);
    ctx.fillStyle = 'rgba(14, 165, 233, 0.18)';
    ctx.fill();
    ctx.font = '700 16px Cairo, sans-serif';
    ctx.fillStyle = '#7DD3FC';
    ctx.fillText('تطبيق PWA قابل للتثبيت · تبديل سريع حتى 3 طلاب على الجهاز', innerX + innerW - 18, innerY + 264);
  } else if (scene.sceneKey === 'sheikh_security') {
    const guards = [
      'حساب الشيخ المالك محمي من التعديل أو الحذف',
      'تدوير رمز دخول فريق التطوير بضغطة واحدة',
      'التحكم الفوري في فتح وإغلاق تسجيل الطلاب والمعلمين',
    ];
    guards.forEach((g, idx) => {
      const gy = innerY + idx * 88;
      const lit = Math.floor(tSec * 0.8) % 3 === idx;
      drawRoundedRect(ctx, innerX, gy, innerW, 72, 16);
      ctx.fillStyle = lit ? 'rgba(5, 150, 105, 0.22)' : 'rgba(30, 41, 59, 0.78)';
      ctx.fill();
      ctx.lineWidth = lit ? 2 : 1;
      ctx.strokeStyle = lit ? '#34D399' : 'rgba(148,163,184,0.22)';
      ctx.stroke();
      ctx.font = '700 18px Cairo, sans-serif';
      ctx.fillStyle = '#ECFDF5';
      ctx.fillText(g, innerX + innerW - 22, gy + 43);
    });
  } else if (scene.sceneKey === 'wirds_grading') {
    // Student Bar + Madi/Lawh + Grades 10,9,8,7,Repeat
    drawRoundedRect(ctx, innerX, innerY, innerW, 64, 16);
    ctx.fillStyle = 'rgba(14, 165, 233, 0.16)';
    ctx.fill();
    ctx.font = '800 20px Cairo, sans-serif';
    ctx.fillStyle = '#F8FAFC';
    ctx.fillText('شريط الطالب: عبد الرحمن محمد · ماضي ولوح اليوم', innerX + innerW - 20, innerY + 40);

    const grades = ['10', '9', '8', '7', 'إعادة'];
    const activeIdx = Math.floor(tSec * 1.1) % grades.length;
    const bw = (innerW - 40) / 5;
    grades.forEach((g, i) => {
      const bx = innerX + (4 - i) * (bw + 10);
      const by = innerY + 86;
      const isSelected = i === activeIdx;
      drawRoundedRect(ctx, bx, by, bw, 68, 14);
      ctx.fillStyle =
        g === 'إعادة'
          ? isSelected
            ? '#E11D48'
            : 'rgba(225, 29, 72, 0.25)'
          : isSelected
          ? '#059669'
          : 'rgba(30, 41, 59, 0.9)';
      ctx.fill();
      ctx.lineWidth = isSelected ? 2 : 1;
      ctx.strokeStyle = isSelected ? '#FFFFFF' : 'rgba(148,163,184,0.25)';
      ctx.stroke();
      ctx.textAlign = 'center';
      ctx.font = '800 21px Cairo, sans-serif';
      ctx.fillStyle = '#FFFFFF';
      ctx.fillText(g, bx + bw / 2, by + 42);
    });

    ctx.textAlign = 'right';
    drawRoundedRect(ctx, innerX, innerY + 176, innerW, 96, 16);
    ctx.fillStyle = 'rgba(30, 41, 59, 0.85)';
    ctx.fill();
    ctx.font = '700 17px Cairo, sans-serif';
    ctx.fillStyle = '#7DD3FC';
    ctx.fillText('عند اختيار «إعادة» يُرحّل نفس الماضي أو اللوح تلقائياً للغد', innerX + innerW - 20, innerY + 216);
    ctx.font = '500 15px Cairo, sans-serif';
    ctx.fillStyle = '#CBD5E1';
    ctx.fillText('الطالب الخاتم يظهر له (الماضي) فقط دون لوح جديد', innerX + innerW - 20, innerY + 250);
  } else if (scene.sceneKey === 'attendance_cron') {
    drawRoundedRect(ctx, innerX, innerY, innerW, 96, 18);
    ctx.fillStyle = 'rgba(217, 119, 6, 0.18)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(251, 191, 36, 0.5)';
    ctx.lineWidth = 1.5;
    ctx.stroke();
    ctx.font = '800 22px Cairo, sans-serif';
    ctx.fillStyle = '#FDE68A';
    ctx.fillText('تجدد اليوم الدراسي تلقائياً: 3:00 صباحاً (القاهرة)', innerX + innerW - 22, innerY + 42);
    ctx.font = '600 16px Cairo, sans-serif';
    ctx.fillStyle = '#FEF3C7';
    ctx.fillText('الانتقال التلقائي لليوم الجديد ورصد الغياب من شريط الطالب', innerX + innerW - 22, innerY + 75);

    const pills = [
      { title: 'حاضر', sub: 'حضور منتظم', color: '#059669' },
      { title: 'غائب', sub: 'خصم -20 نقطة', color: '#E11D48' },
      { title: 'بعذر', sub: 'استرداد +20 عكسي', color: '#0284C7' },
    ];
    const pw = (innerW - 24) / 3;
    pills.forEach((p, i) => {
      const px = innerX + (2 - i) * (pw + 12);
      const py = innerY + 120;
      const focus = Math.floor(tSec) % 3 === i;
      drawRoundedRect(ctx, px, py, pw, 140, 16);
      ctx.fillStyle = focus ? p.color : 'rgba(30, 41, 59, 0.85)';
      ctx.fill();
      ctx.textAlign = 'center';
      ctx.font = '800 24px Cairo, sans-serif';
      ctx.fillStyle = '#FFFFFF';
      ctx.fillText(p.title, px + pw / 2, py + 64);
      ctx.font = '600 15px Cairo, sans-serif';
      ctx.fillStyle = 'rgba(255,255,255,0.88)';
      ctx.fillText(p.sub, px + pw / 2, py + 102);
    });
    ctx.textAlign = 'right';
  } else if (scene.sceneKey === 'points_rewards') {
    const items = [
      { label: 'الحفظ والتسميع اليومي', delta: '+15 نقطة', color: '#10B981' },
      { label: 'تكرار المراجعة', delta: '-5 نقاط', color: '#F59E0B' },
      { label: 'استبدال جائزة معتمدة', delta: 'كتالوج الجوائز', color: '#A78BFA' },
    ];
    items.forEach((it, i) => {
      const iy = innerY + i * 90;
      drawRoundedRect(ctx, innerX, iy, innerW, 74, 16);
      ctx.fillStyle = 'rgba(30, 41, 59, 0.86)';
      ctx.fill();
      ctx.strokeStyle = 'rgba(167, 139, 250, 0.35)';
      ctx.lineWidth = 1.2;
      ctx.stroke();

      ctx.textAlign = 'right';
      ctx.font = '700 19px Cairo, sans-serif';
      ctx.fillStyle = '#F8FAFC';
      ctx.fillText(it.label, innerX + innerW - 22, iy + 45);

      ctx.textAlign = 'left';
      ctx.font = '800 19px Cairo, sans-serif';
      ctx.fillStyle = it.color;
      ctx.fillText(it.delta, innerX + 22, iy + 45);
    });
    ctx.textAlign = 'right';
  } else if (scene.sceneKey === 'ai_voice_control') {
    // Animated AI Audio Waveform + Sheikh command badges
    drawRoundedRect(ctx, innerX, innerY, innerW, 128, 20);
    ctx.fillStyle = 'rgba(8, 145, 178, 0.18)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(34, 211, 238, 0.45)';
    ctx.lineWidth = 1.5;
    ctx.stroke();

    const barCount = 22;
    const totalBarsW = innerW - 80;
    const barGap = totalBarsW / barCount;
    for (let i = 0; i < barCount; i++) {
      const wave = isSpeaking
        ? 18 + 56 * Math.abs(Math.sin(tSec * 5.2 + i * 0.45))
        : 14 + 18 * Math.abs(Math.sin(tSec * 2 + i * 0.4));
      const bx = innerX + 40 + i * barGap;
      const by = innerY + 64 - wave / 2;
      drawRoundedRect(ctx, bx, by, Math.max(6, barGap * 0.55), wave, 4);
      ctx.fillStyle = '#22D3EE';
      ctx.fill();
    }

    const cmds = [
      'أمر صوتي بالعربية ← تعديل إعدادات المنصة',
      'إضافة أو تقييم الطلاب والمعلمين · قراءة الرد صوتياً',
    ];
    cmds.forEach((c, i) => {
      const cy = innerY + 148 + i * 64;
      drawRoundedRect(ctx, innerX, cy, innerW, 52, 14);
      ctx.fillStyle = 'rgba(30, 41, 59, 0.85)';
      ctx.fill();
      ctx.font = '700 17px Cairo, sans-serif';
      ctx.fillStyle = '#ECFEFF';
      ctx.fillText(c, innerX + innerW - 20, cy + 33);
    });
  } else if (scene.sceneKey === 'community_support') {
    const bubbles = [
      { who: 'جروب المنصة الجماعي', text: 'تفاعل لحظي ومشاركة الصور بين المشايخ والمعلمين والطلاب', xShift: 0 },
      { who: 'الدعم الفني الداخلي', text: 'تذاكر دعم مباشر ولقطات شاشة لحل المشكلات فوراً', xShift: 26 },
      { who: 'المعاينة الإدارية الموثقة', text: 'فحص حساب الطالب بموافقة موثقة في سجل التدقيق', xShift: 0 },
    ];
    bubbles.forEach((b, i) => {
      const by = innerY + i * 90;
      drawRoundedRect(ctx, innerX + b.xShift, by, innerW - 26, 74, 16);
      ctx.fillStyle = i % 2 === 0 ? 'rgba(22, 163, 74, 0.22)' : 'rgba(30, 41, 59, 0.88)';
      ctx.fill();
      ctx.font = '800 17px Cairo, sans-serif';
      ctx.fillStyle = '#86EFAC';
      ctx.fillText(b.who, innerX + b.xShift + (innerW - 26) - 18, by + 29);
      ctx.font = '500 15px Cairo, sans-serif';
      ctx.fillStyle = '#E2E8F0';
      ctx.fillText(b.text, innerX + b.xShift + (innerW - 26) - 18, by + 56);
    });
  } else {
    // team_database_lock
    const blocks = [
      { title: 'قاعدة بيانات PostgreSQL دائمة', sub: 'حفظ مستمر على Vercel Serverless', bg: 'rgba(16,185,129,0.2)', border: '#34D399' },
      { title: 'زر قفل المنصة وقت التحديثات', sub: 'إغلاق فوري للوصول لحين انتهاء الصيانة', bg: `rgba(225,29,72,${0.2 + 0.14 * pulse})`, border: '#FB7185' },
      { title: 'سجل التدقيق وتشخيص الأعطال', sub: 'تتبع دقيق لكل عملية لحماية المنصة', bg: 'rgba(30,41,59,0.85)', border: 'rgba(148,163,184,0.3)' },
    ];
    blocks.forEach((bl, i) => {
      const by = innerY + i * 90;
      drawRoundedRect(ctx, innerX, by, innerW, 74, 16);
      ctx.fillStyle = bl.bg;
      ctx.fill();
      ctx.strokeStyle = bl.border;
      ctx.lineWidth = 1.5;
      ctx.stroke();
      ctx.font = '800 18px Cairo, sans-serif';
      ctx.fillStyle = '#FFFFFF';
      ctx.fillText(bl.title, innerX + innerW - 20, by + 31);
      ctx.font = '500 15px Cairo, sans-serif';
      ctx.fillStyle = '#CBD5E1';
      ctx.fillText(bl.sub, innerX + innerW - 20, by + 57);
    });
  }

  ctx.restore();
}

function renderVideoFrame(
  ctx: CanvasRenderingContext2D,
  script: PlatformTourScript,
  sceneIndex: number,
  sceneElapsedSec: number,
  sceneDurationSec: number,
  showSubtitles: boolean,
  isSpeaking: boolean
) {
  const scene = script.scenes[sceneIndex];
  if (!scene) return;
  const palette = getScenePalette(scene.sceneKey);
  const progress = Math.min(1, Math.max(0, sceneElapsedSec / Math.max(1, sceneDurationSec)));

  // Background clean gradient
  const grad = ctx.createLinearGradient(0, 0, CANVAS_W, CANVAS_H);
  grad.addColorStop(0, '#0B1324');
  grad.addColorStop(0.55, '#111C35');
  grad.addColorStop(1, '#0D172B');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, CANVAS_W, CANVAS_H);

  // Subtle decorative glow matching scene accent
  const glow = ctx.createRadialGradient(CANVAS_W * 0.78, 170, 20, CANVAS_W * 0.78, 170, 440);
  glow.addColorStop(0, `${palette.accent}2B`);
  glow.addColorStop(1, 'rgba(15, 23, 42, 0)');
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, CANVAS_W, CANVAS_H);

  // Top Header Strip
  ctx.save();
  ctx.direction = 'rtl';
  ctx.textAlign = 'right';
  ctx.font = '800 24px Cairo, sans-serif';
  ctx.fillStyle = '#F8FAFC';
  ctx.fillText(script.title.slice(0, 62), CANVAS_W - 64, 58);

  ctx.font = '600 15px Cairo, sans-serif';
  ctx.fillStyle = '#94A3B8';
  ctx.fillText(script.subtitle.slice(0, 80), CANVAS_W - 64, 88);

  // Scene Badge Chip on Left Top
  const stepLabel = `مشهد ${sceneIndex + 1} من ${script.scenes.length}`;
  drawRoundedRect(ctx, 64, 34, 190, 42, 12);
  ctx.fillStyle = 'rgba(30, 41, 59, 0.9)';
  ctx.fill();
  ctx.strokeStyle = palette.accent;
  ctx.lineWidth = 1.5;
  ctx.stroke();
  ctx.textAlign = 'center';
  ctx.font = '700 16px Cairo, sans-serif';
  ctx.fillStyle = '#E2E8F0';
  ctx.fillText(stepLabel, 64 + 95, 61);

  // Divider line
  ctx.fillStyle = 'rgba(148, 163, 184, 0.18)';
  ctx.fillRect(64, 114, CANVAS_W - 128, 1.5);

  // Right Side Editorial Content Column (Title + Badge + 3 Animated Summary Cards)
  const rightX = 648;
  const rightW = CANVAS_W - 64 - rightX;

  drawRoundedRect(ctx, CANVAS_W - 64 - 230, 140, 230, 36, 10);
  ctx.fillStyle = `${palette.accent}33`;
  ctx.fill();
  ctx.textAlign = 'center';
  ctx.font = '800 16px Cairo, sans-serif';
  ctx.fillStyle = '#F8FAFC';
  ctx.fillText(scene.badge, CANVAS_W - 64 - 115, 164);

  ctx.textAlign = 'right';
  ctx.font = '800 34px Cairo, sans-serif';
  ctx.fillStyle = '#FFFFFF';
  const titleLines = wrapArabicLines(ctx, scene.title, rightW);
  titleLines.slice(0, 2).forEach((line, idx) => {
    ctx.fillText(line, CANVAS_W - 64, 218 + idx * 44);
  });

  const pointsStartY = 218 + Math.min(2, titleLines.length) * 44 + 26;
  scene.summaryPoints.slice(0, 4).forEach((pt, idx) => {
    const revealAt = idx * 0.14;
    const alpha = Math.min(1, Math.max(0.25, (progress - revealAt) * 3.5 + 0.35));
    const py = pointsStartY + idx * 72;
    ctx.globalAlpha = alpha;
    drawRoundedRect(ctx, rightX, py, rightW, 58, 14);
    ctx.fillStyle = 'rgba(30, 41, 59, 0.78)';
    ctx.fill();
    ctx.strokeStyle = idx === Math.floor(progress * scene.summaryPoints.length) ? palette.accent : 'rgba(148, 163, 184, 0.2)';
    ctx.lineWidth = 1.5;
    ctx.stroke();

    ctx.textAlign = 'right';
    ctx.font = '600 18px Cairo, sans-serif';
    ctx.fillStyle = '#F1F5F9';
    ctx.fillText(`•  ${pt}`, CANVAS_W - 64 - 20, py + 36);
  });
  ctx.globalAlpha = 1;

  // Left Visual UI Diagram
  drawSceneVisualDiagram(ctx, scene, sceneElapsedSec, isSpeaking);

  // Bottom Captions Strip
  if (showSubtitles && scene.narration) {
    drawRoundedRect(ctx, 64, 584, CANVAS_W - 128, 86, 16);
    ctx.fillStyle = 'rgba(2, 6, 23, 0.82)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.22)';
    ctx.lineWidth = 1;
    ctx.stroke();

    ctx.textAlign = 'center';
    ctx.font = '600 18px Cairo, sans-serif';
    ctx.fillStyle = '#F8FAFC';
    const subLines = wrapArabicLines(ctx, scene.narration, CANVAS_W - 180);
    // Show scrolling 2-line caption slice synced with progress
    const maxStart = Math.max(0, subLines.length - 2);
    const startLine = Math.min(maxStart, Math.floor(progress * Math.max(1, subLines.length - 1)));
    const visible = subLines.slice(startLine, startLine + 2);
    visible.forEach((line, idx) => {
      ctx.fillText(line, CANVAS_W / 2, 619 + idx * 30);
    });
  }

  // Bottom Timeline Progress Bar across Scenes
  const barY = 690;
  const barTotalW = CANVAS_W - 128;
  const gap = 8;
  const segW = (barTotalW - gap * (script.scenes.length - 1)) / script.scenes.length;
  for (let i = 0; i < script.scenes.length; i++) {
    const sx = CANVAS_W - 64 - (i + 1) * segW - i * gap;
    drawRoundedRect(ctx, sx, barY, segW, 8, 4);
    ctx.fillStyle = 'rgba(148, 163, 184, 0.25)';
    ctx.fill();
    const fillRatio = i < sceneIndex ? 1 : i === sceneIndex ? progress : 0;
    if (fillRatio > 0) {
      drawRoundedRect(ctx, sx + segW * (1 - fillRatio), barY, segW * fillRatio, 8, 4);
      ctx.fillStyle = palette.accent;
      ctx.fill();
    }
  }

  ctx.restore();
}

export const PlatformTourVideoModal: React.FC<PlatformTourVideoModalProps> = ({
  open,
  initialFocusRole = 'all',
  onClose,
}) => {
  const [focusRole, setFocusRole] = useState<TourFocusRole>(initialFocusRole);
  const [script, setScript] = useState<PlatformTourScript | null>(null);
  const [generatingScript, setGeneratingScript] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [sceneIndex, setSceneIndex] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [isMuted, setIsMuted] = useState(false);
  const [showSubtitles, setShowSubtitles] = useState(true);
  const [loadingAudioForScene, setLoadingAudioForScene] = useState<number | null>(null);
  const [sceneElapsedSec, setSceneElapsedSec] = useState(0);
  const [sceneDurationSec, setSceneDurationSec] = useState(14);

  // Audio cache keyed by scene id
  const audioCacheRef = useRef<Map<string, string>>(new Map());
  const audioElRef = useRef<HTMLAudioElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const rafRef = useRef<number | null>(null);
  const playStartTimeRef = useRef<number>(0);

  // Video export state
  const [exporting, setExporting] = useState(false);
  const [exportStatus, setExportStatus] = useState<string | null>(null);
  const [exportProgress, setExportProgress] = useState(0);
  const exportCancelledRef = useRef(false);

  const stopAudio = useCallback(() => {
    if (audioElRef.current) {
      audioElRef.current.pause();
      audioElRef.current.onended = null;
      audioElRef.current = null;
    }
  }, []);

  const fetchSceneAudioBase64 = useCallback(async (scene: PlatformTourScene): Promise<string> => {
    const cached = audioCacheRef.current.get(scene.id);
    if (cached) return cached;
    const res = await apiRequest<{ audioBase64: string; audioMimeType: string }>(
      '/api/ai/tour-video/audio',
      {
        method: 'POST',
        body: JSON.stringify({ text: scene.narration }),
      }
    );
    if (!res.audioBase64) {
      throw new Error('تعذر جلب التعليق الصوتي للمشهد.');
    }
    audioCacheRef.current.set(scene.id, res.audioBase64);
    return res.audioBase64;
  }, []);

  const generateScript = useCallback(
    async (role: TourFocusRole) => {
      stopAudio();
      setIsPlaying(false);
      setGeneratingScript(true);
      setError(null);
      audioCacheRef.current.clear();
      try {
        const res = await apiRequest<PlatformTourScript>('/api/ai/tour-video/script', {
          method: 'POST',
          body: JSON.stringify({ focusRole: role }),
        });
        setScript(res);
        setSceneIndex(0);
        setSceneElapsedSec(0);
        setSceneDurationSec(res.scenes[0]?.durationHintSec || 14);
        // Auto-start playback cleanly once script arrives
        setIsPlaying(true);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'تعذر توليد فيديو الشرح بالذكاء الاصطناعي.');
      } finally {
        setGeneratingScript(false);
      }
    },
    [stopAudio]
  );

  // Sync initialFocusRole when modal opens for the first time
  useEffect(() => {
    if (open && !script && !generatingScript) {
      setFocusRole(initialFocusRole);
      void generateScript(initialFocusRole);
    }
    if (!open) {
      stopAudio();
      setIsPlaying(false);
      exportCancelledRef.current = true;
    }
  }, [open, initialFocusRole, script, generatingScript, generateScript, stopAudio]);

  // Play active scene narration when playing + sceneIndex changes
  useEffect(() => {
    if (!open || !script || !isPlaying) {
      stopAudio();
      return;
    }

    const currentScene = script.scenes[sceneIndex];
    if (!currentScene) return;

    let cancelled = false;
    stopAudio();
    setLoadingAudioForScene(sceneIndex);
    setSceneElapsedSec(0);
    setSceneDurationSec(currentScene.durationHintSec);

    (async () => {
      try {
        const b64 = await fetchSceneAudioBase64(currentScene);
        if (cancelled) return;
        setLoadingAudioForScene(null);

        const audio = new Audio(`data:audio/wav;base64,${b64}`);
        audio.muted = isMuted;
        audioElRef.current = audio;

        audio.onloadedmetadata = () => {
          if (!cancelled && Number.isFinite(audio.duration) && audio.duration > 1) {
            setSceneDurationSec(audio.duration);
          }
        };

        audio.onended = () => {
          if (cancelled) return;
          if (sceneIndex + 1 < script.scenes.length) {
            setSceneIndex((prev) => prev + 1);
          } else {
            setIsPlaying(false);
            setSceneElapsedSec(0);
          }
        };

        playStartTimeRef.current = performance.now();
        await audio.play();

        // Prefetch next scene audio silently in background
        const nextScene = script.scenes[sceneIndex + 1];
        if (nextScene && !audioCacheRef.current.has(nextScene.id)) {
          void fetchSceneAudioBase64(nextScene).catch(() => undefined);
        }
      } catch (err) {
        if (!cancelled) {
          setLoadingAudioForScene(null);
          const msg = err instanceof Error ? err.message : String(err);
          const isAutoplayBlocked =
            (err instanceof DOMException && err.name === 'NotAllowedError') ||
            /notallowed|interact|autoplay/i.test(msg);
          if (!isAutoplayBlocked) {
            setError(err instanceof Error ? err.message : 'تعذر تشغيل الصوت للمشهد.');
          }
          setIsPlaying(false);
        }
      }
    })();

    return () => {
      cancelled = true;
      stopAudio();
    };
  }, [open, script, sceneIndex, isPlaying, isMuted, fetchSceneAudioBase64, stopAudio]);

  // Keep mute toggle reactive on active Audio element
  useEffect(() => {
    if (audioElRef.current) {
      audioElRef.current.muted = isMuted;
    }
  }, [isMuted]);

  // Animation render loop for canvas (uses refs to avoid restarting RAF every frame)
  const sceneElapsedRef = useRef(0);
  const sceneDurationRef = useRef(14);
  useEffect(() => {
    sceneElapsedRef.current = sceneElapsedSec;
  }, [sceneElapsedSec]);
  useEffect(() => {
    sceneDurationRef.current = sceneDurationSec;
  }, [sceneDurationSec]);

  useEffect(() => {
    if (!open || !script) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let alive = true;
    let lastShownSec = -1;
    const tick = () => {
      if (!alive) return;
      let elapsed = sceneElapsedRef.current;
      let dur = sceneDurationRef.current;
      if (isPlaying && audioElRef.current) {
        elapsed = audioElRef.current.currentTime || 0;
        if (Number.isFinite(audioElRef.current.duration) && audioElRef.current.duration > 1) {
          dur = audioElRef.current.duration;
          sceneDurationRef.current = dur;
        }
        sceneElapsedRef.current = elapsed;
        const floored = Math.floor(elapsed);
        if (floored !== lastShownSec) {
          lastShownSec = floored;
          setSceneElapsedSec(elapsed);
        }
      }
      renderVideoFrame(ctx, script, sceneIndex, elapsed, dur, showSubtitles, isPlaying && !isMuted);
      rafRef.current = requestAnimationFrame(tick);
    };

    void document.fonts.ready.then(() => {
      if (alive) {
        rafRef.current = requestAnimationFrame(tick);
      }
    });

    return () => {
      alive = false;
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
    };
  }, [open, script, sceneIndex, isPlaying, isMuted, showSubtitles]);

  const handleExportVideo = async () => {
    if (!script || exporting) return;
    if (typeof MediaRecorder === 'undefined') {
      setError('متصفحك الحالي لا يدعم تصدير الفيديو المباشر (MediaRecorder).');
      return;
    }

    stopAudio();
    setIsPlaying(false);
    setError(null);
    setExporting(true);
    exportCancelledRef.current = false;
    setExportProgress(0);
    setExportStatus('جاري تجهيز التعليق الصوتي بالذكاء الاصطناعي لجميع المشاهد...');

    let audioCtx: AudioContext | null = null;
    try {
      await document.fonts.ready;
      const AudioCtxClass = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      audioCtx = new AudioCtxClass();
      if (audioCtx.state === 'suspended') {
        await audioCtx.resume();
      }

      const decodedScenes: Array<{ scene: PlatformTourScene; buffer: AudioBuffer; duration: number }> = [];
      for (let i = 0; i < script.scenes.length; i++) {
        if (exportCancelledRef.current) return;
        const sc = script.scenes[i];
        setExportStatus(`تجهيز صوت المشهد ${i + 1} من ${script.scenes.length}...`);
        setExportProgress(Math.round(((i + 0.5) / script.scenes.length) * 35));
        const b64 = await fetchSceneAudioBase64(sc);
        const bytes = base64ToUint8Array(b64);
        const copyBuffer = new ArrayBuffer(bytes.byteLength);
        new Uint8Array(copyBuffer).set(bytes);
        const audioBuf = await audioCtx.decodeAudioData(copyBuffer);
        decodedScenes.push({ scene: sc, buffer: audioBuf, duration: audioBuf.duration });
      }

      if (exportCancelledRef.current) return;

      const offscreen = document.createElement('canvas');
      offscreen.width = CANVAS_W;
      offscreen.height = CANVAS_H;
      const offCtx = offscreen.getContext('2d');
      if (!offCtx) throw new Error('تعذر تهيئة محرك الرسم لتصدير الفيديو.');

      const canvasStream = offscreen.captureStream(30);
      const audioDest = audioCtx.createMediaStreamDestination();
      const combinedStream = new MediaStream([
        ...canvasStream.getVideoTracks(),
        ...audioDest.stream.getAudioTracks(),
      ]);

      const mimeCandidate = MediaRecorder.isTypeSupported('video/webm;codecs=vp9,opus')
        ? 'video/webm;codecs=vp9,opus'
        : MediaRecorder.isTypeSupported('video/webm;codecs=vp8,opus')
        ? 'video/webm;codecs=vp8,opus'
        : 'video/webm';

      const recorder = new MediaRecorder(combinedStream, {
        mimeType: mimeCandidate,
        videoBitsPerSecond: 3_000_000,
      });

      const chunks: BlobPart[] = [];
      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) chunks.push(ev.data);
      };

      const recordingDone = new Promise<Blob>((resolve, reject) => {
        recorder.onstop = () => resolve(new Blob(chunks, { type: mimeCandidate }));
        recorder.onerror = () => reject(new Error('حدث خطأ أثناء تسجيل ملف الفيديو.'));
      });

      recorder.start(250);
      const totalDuration = decodedScenes.reduce((acc, s) => acc + s.duration, 0);

      for (let i = 0; i < decodedScenes.length; i++) {
        if (exportCancelledRef.current) {
          recorder.stop();
          return;
        }
        const { buffer, duration } = decodedScenes[i];
        setExportStatus(`جاري دمج وتسجيل المشهد ${i + 1} من ${decodedScenes.length}...`);

        const src = audioCtx.createBufferSource();
        src.buffer = buffer;
        src.connect(audioDest);

        const startedAt = performance.now();
        src.start();

        await new Promise<void>((resolve) => {
          const drawStep = () => {
            if (exportCancelledRef.current) {
              try {
                src.stop();
              } catch {
                // ignore
              }
              resolve();
              return;
            }
            const elapsed = (performance.now() - startedAt) / 1000;
            renderVideoFrame(offCtx, script, i, Math.min(elapsed, duration), duration, showSubtitles, true);
            const pastDone = decodedScenes.slice(0, i).reduce((a, b) => a + b.duration, 0) + Math.min(elapsed, duration);
            setExportProgress(35 + Math.round((pastDone / Math.max(1, totalDuration)) * 63));
            if (elapsed >= duration) {
              resolve();
            } else {
              requestAnimationFrame(drawStep);
            }
          };
          drawStep();
        });
      }

      setExportProgress(99);
      setExportStatus('جاري حفظ ملف الفيديو النهائي...');
      recorder.stop();
      const finalBlob = await recordingDone;

      if (!exportCancelledRef.current) {
        const url = URL.createObjectURL(finalBlob);
        const link = document.createElement('a');
        link.href = url;
        link.download = 'منصة-دار-القرآن-شرح-تفاعلي.webm';
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        setTimeout(() => URL.revokeObjectURL(url), 4000);
        setExportProgress(100);
        setExportStatus('تم تحميل الفيديو الكامل بنجاح!');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر تصدير ملف الفيديو.');
    } finally {
      if (audioCtx) {
        void audioCtx.close().catch(() => undefined);
      }
      setExporting(false);
    }
  };

  const formattedTime = useMemo(() => {
    const formatSec = (s: number) => {
      const clean = Math.max(0, Math.floor(s));
      const m = Math.floor(clean / 60);
      const rem = clean % 60;
      return `${String(m).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
    };
    return `${formatSec(sceneElapsedSec)} / ${formatSec(sceneDurationSec)}`;
  }, [sceneElapsedSec, sceneDurationSec]);

  if (!open) return null;

  const activeScene = script?.scenes[sceneIndex];

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/75 p-3 sm:p-5 backdrop-blur-xs">
      <div className="flex max-h-[94vh] w-full max-w-6xl flex-col overflow-hidden rounded-3xl border border-slate-200 bg-white shadow-2xl">
        {/* Top Bar */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 bg-slate-50 px-5 py-3.5">
          <div className="flex items-center gap-3 min-w-0">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-sky-600 text-white">
              <Film className="h-5 w-5" />
            </div>
            <div className="min-w-0">
              <h2 className="truncate text-sm sm:text-base font-extrabold text-slate-900">
                فيديو شرح المنصة بالذكاء الاصطناعي
              </h2>
              <p className="truncate text-[11px] sm:text-xs text-slate-500">
                سيناريو مرئي وتعليق صوتي عربي يشرح جميع أقسام وصلاحيات المنصة
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <select
              value={focusRole}
              disabled={generatingScript || exporting}
              onChange={(e) => {
                const next = e.target.value as TourFocusRole;
                setFocusRole(next);
                void generateScript(next);
              }}
              className="rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs font-bold text-slate-700 outline-none focus:border-sky-500"
            >
              {FOCUS_OPTIONS.map((opt) => (
                <option key={opt.id} value={opt.id}>
                  {opt.label}
                </option>
              ))}
            </select>

            <button
              type="button"
              disabled={generatingScript || exporting}
              onClick={() => void generateScript(focusRole)}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs font-bold text-slate-700 hover:bg-slate-100 whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 text-sky-600 ${generatingScript ? 'animate-spin' : ''}`} />
              إعادة التوليد
            </button>

            <button
              type="button"
              disabled={!script || generatingScript || exporting}
              onClick={() => void handleExportVideo()}
              className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-3.5 py-1.5 text-xs font-bold text-white hover:bg-emerald-700 whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
            >
              {exporting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}
              تحميل الفيديو (.webm)
            </button>

            <button
              type="button"
              onClick={() => {
                exportCancelledRef.current = true;
                stopAudio();
                onClose();
              }}
              className="rounded-xl border border-slate-200 bg-white p-1.5 text-slate-500 hover:bg-rose-50 hover:text-rose-600 cursor-pointer"
              aria-label="إغلاق"
            >
              <X className="h-5 w-5" />
            </button>
          </div>
        </div>

        {/* Main Workspace: Stage + Chapter Deck */}
        <div className="flex flex-1 flex-col overflow-y-auto lg:flex-row lg:overflow-hidden">
          {/* Interactive HD Stage */}
          <div className="flex flex-1 flex-col bg-slate-950 p-4 sm:p-5">
            {error && (
              <div className="mb-3 rounded-xl border border-rose-500/40 bg-rose-950/70 px-4 py-2.5 text-xs font-semibold text-rose-100">
                {error}
              </div>
            )}

            {script?.modelNotice && !error && (
              <div className="mb-3 rounded-xl border border-sky-500/40 bg-sky-950/70 px-4 py-2 text-xs font-medium text-sky-100">
                {script.modelNotice}
              </div>
            )}

            {exportStatus && (
              <div className="mb-3 rounded-xl border border-emerald-500/40 bg-emerald-950/70 px-4 py-2.5 text-xs font-semibold text-emerald-100 flex items-center justify-between gap-3">
                <span className="flex items-center gap-2">
                  {exporting ? <Loader2 className="h-4 w-4 animate-spin shrink-0" /> : <CheckCircle2 className="h-4 w-4 text-emerald-400 shrink-0" />}
                  {exportStatus}
                </span>
                <span className="font-mono tabular-nums text-emerald-300">{exportProgress}%</span>
              </div>
            )}

            <div className="relative flex-1 flex items-center justify-center rounded-2xl border border-slate-800 bg-[#0B1324] overflow-hidden">
              {generatingScript || !script ? (
                <div className="flex flex-col items-center justify-center py-20 text-center px-6">
                  <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-sky-500/15 text-sky-400 mb-4">
                    <Sparkles className="h-7 w-7 animate-spin" />
                  </div>
                  <div className="text-base font-extrabold text-white">
                    جاري تأليف وإخراج فيديو شرح المنصة بالذكاء الاصطناعي...
                  </div>
                  <p className="mt-1.5 text-xs text-slate-400 max-w-md">
                    يقوم الذكاء الاصطناعي بإعداد مشاهد الشرح التفصيلية والتعليق الصوتي العربي لكل قسم في المنصة.
                  </p>
                </div>
              ) : (
                <>
                  <canvas
                    ref={canvasRef}
                    width={CANVAS_W}
                    height={CANVAS_H}
                    className="h-auto w-full max-h-[54vh] aspect-video object-contain"
                  />
                  {loadingAudioForScene === sceneIndex && isPlaying && (
                    <div className="absolute top-3 left-3 inline-flex items-center gap-2 rounded-xl bg-slate-900/90 border border-slate-700 px-3 py-1.5 text-xs font-bold text-sky-300">
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      جاري توليد صوت المشهد...
                    </div>
                  )}
                </>
              )}
            </div>

            {/* Playback Controls Bar */}
            <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-800 bg-slate-900/90 px-4 py-2.5 text-white">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={!script || generatingScript || exporting}
                  onClick={() => setIsPlaying((p) => !p)}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-sky-600 px-4 py-2 text-xs font-extrabold text-white hover:bg-sky-500 whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
                >
                  {isPlaying ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4" />}
                  {isPlaying ? 'إيقاف مؤقت' : 'تشغيل الشرح'}
                </button>

                <button
                  type="button"
                  disabled={!script || sceneIndex === 0 || exporting}
                  onClick={() => setSceneIndex((i) => Math.max(0, i - 1))}
                  className="rounded-xl border border-slate-700 bg-slate-800 p-2 text-slate-200 hover:bg-slate-700 cursor-pointer disabled:opacity-40"
                  title="المشهد السابق"
                >
                  <ChevronRight className="h-4 w-4" />
                </button>

                <button
                  type="button"
                  disabled={!script || sceneIndex >= (script?.scenes.length || 1) - 1 || exporting}
                  onClick={() => setSceneIndex((i) => Math.min((script?.scenes.length || 1) - 1, i + 1))}
                  className="rounded-xl border border-slate-700 bg-slate-800 p-2 text-slate-200 hover:bg-slate-700 cursor-pointer disabled:opacity-40"
                  title="المشهد التالي"
                >
                  <ChevronLeft className="h-4 w-4" />
                </button>

                <span className="px-2 font-mono text-xs tabular-nums text-slate-300">
                  {formattedTime}
                </span>
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setShowSubtitles((s) => !s)}
                  className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-bold whitespace-nowrap cursor-pointer ${
                    showSubtitles
                      ? 'border-sky-500/60 bg-sky-500/15 text-sky-300'
                      : 'border-slate-700 bg-slate-800 text-slate-300'
                  }`}
                >
                  <Captions className="h-3.5 w-3.5" />
                  الترجمة النصية
                </button>

                <button
                  type="button"
                  onClick={() => setIsMuted((m) => !m)}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-bold text-slate-200 hover:bg-slate-700 whitespace-nowrap cursor-pointer"
                >
                  {isMuted ? <VolumeX className="h-3.5 w-3.5 text-rose-400" /> : <Volume2 className="h-3.5 w-3.5 text-emerald-400" />}
                  {isMuted ? 'مكتوم' : 'الصوت مفعّل'}
                </button>
              </div>
            </div>
          </div>

          {/* Right/Side Chapter & Script Deck */}
          <aside className="w-full lg:w-84 shrink-0 border-t lg:border-t-0 lg:border-r border-slate-200 bg-[#F8FAFC] p-4 flex flex-col overflow-y-auto">
            <div className="flex items-center justify-between pb-3 border-b border-slate-200">
              <span className="text-xs font-extrabold text-slate-800">فصول الفيديو التفاعلي</span>
              {script && (
                <span className="font-mono text-xs font-bold tabular-nums text-sky-700">
                  {String(sceneIndex + 1).padStart(2, '0')} / {String(script.scenes.length).padStart(2, '0')}
                </span>
              )}
            </div>

            <div className="mt-3 space-y-2 flex-1 overflow-y-auto">
              {(script?.scenes || []).map((sc, idx) => {
                const active = idx === sceneIndex;
                return (
                  <button
                    key={sc.id}
                    type="button"
                    disabled={exporting}
                    onClick={() => {
                      setSceneIndex(idx);
                      setSceneElapsedSec(0);
                      setIsPlaying(true);
                    }}
                    className={`w-full rounded-xl border p-3 text-right transition cursor-pointer ${
                      active
                        ? 'border-sky-500 bg-sky-50/90'
                        : 'border-slate-200 bg-white hover:border-slate-300'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[11px] font-bold text-sky-700">{sc.badge}</span>
                      <span className="font-mono text-[11px] tabular-nums text-slate-400">
                        {String(idx + 1).padStart(2, '0')}
                      </span>
                    </div>
                    <div className="mt-1 text-xs font-extrabold text-slate-900 line-clamp-1">
                      {sc.title}
                    </div>
                  </button>
                );
              })}
            </div>

            {activeScene && (
              <div className="mt-3 rounded-xl border border-slate-200 bg-white p-3">
                <div className="text-[11px] font-extrabold text-slate-500 mb-1">
                  النص المنطوق للمشهد الحالي:
                </div>
                <p className="text-xs leading-relaxed text-slate-700">
                  {activeScene.narration}
                </p>
              </div>
            )}
          </aside>
        </div>
      </div>
    </div>
  );
};
