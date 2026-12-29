/**
 * 今日练习报告弹窗视图：只负责把 stats 报告渲染到 DOM，
 * 显隐、外部点击与 Esc 由通用浮层控制器统一管理。
 */
import { buildReport } from '../stats';
import { currentStageIndex, stageGap, STAGES } from '../learningPath';
import { t, tr, trf } from '../i18n';
import { STAGE_KEY } from '../i18n/keys';
import type { PopoverController } from '../popover';

const $ = (id: string): HTMLElement => document.getElementById(id)!;

export class ReportView {
  constructor(private readonly popovers: PopoverController) {}

  isOpen(): boolean {
    return this.popovers.isOpen($('report-modal'));
  }

  /** 渲染报告内容（语言切换时若弹窗仍打开也复用此方法） */
  render(): void {
    const r = buildReport();
    $('rp-seconds').textContent = String(Math.round(r.seconds / 60));
    $('rp-ok').textContent = String(r.ok);
    $('rp-err').textContent = String(r.err);
    $('rp-streak').textContent = `🔥 ${r.streak}`;
    $('rp-week').textContent = `${r.weekCount}/5`;
    const row = (m: { unit: string; value: number; attempts: number; fresh: boolean }) =>
      `<span class="report-row"><b>${m.unit}</b> ${t('report.mastery-tries', m.value, m.attempts, m.fresh ? t('report.practised-today') : '')}</span>`;
    const strongest = $('rp-strongest');
    strongest.innerHTML = r.strongest.length
      ? r.strongest.map(row).join('')
      : `<span class="report-row dim">${t('report.practice-data-yet-play')}</span>`;
    const weakest = $('rp-weakest');
    weakest.innerHTML = r.weakest.length
      ? r.weakest.map(row).join('')
      : `<span class="report-row dim">${t('report.weak-spots-yet')}</span>`;
    const rec = $('rp-recommend');
    rec.innerHTML = r.recommendations.length
      ? r.recommendations.map(row).join('')
      : `<span class="report-row dim">${t('report.mastery-looks-good-keep')}</span>`;
    // 进阶路径：明确写出当前关卡与下一关还差的和弦
    const idx = currentStageIndex();
    const stage = STAGES[idx];
    $('rp-stage').innerHTML = `<span class="report-row"><b>${t('report.stage', String(idx + 1))} · ${t(STAGE_KEY[String(stage.id)].title)}</b> ${t(STAGE_KEY[String(stage.id)].hint)}</span>`;
    const gap = stageGap(idx);
    $('rp-stage-gap').innerHTML = gap.length
      ? `<span class="report-row">${t('report.next-stage-needs')}${gap.map((u) => `<b>${u}</b>`).join(' · ')}</span>`
      : `<span class="report-row dim">${t('report.mastery-reached-keep')}</span>`;
    $('rp-unlock').classList.add('hidden');
  }
}
