/**
 * F36 分享卡：用 Canvas 绘制正式报告摘要并导出 PNG。
 *
 * 只使用报告中已有的标题、分数和文字；不生成录用概率、不补造指标。
 * 颜色来自 Design Tokens，深色/浅色主题跟随当前界面。
 */

export interface ShareCardData {
  title: string;
  score: number | null;
  lines: string[];
  footer: string;
  brand: string;
  scoreLabel: string;
}

function token(name: string, fallback: string): string {
  if (typeof window === "undefined") return fallback;
  const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return value || fallback;
}

function wrap(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
): string[] {
  const lines: string[] = [];
  let current = "";
  for (const char of text) {
    const next = current + char;
    if (ctx.measureText(next).width > maxWidth && current) {
      lines.push(current);
      current = char;
    } else {
      current = next;
    }
  }
  if (current) lines.push(current);
  return lines;
}

export function drawShareCard(canvas: HTMLCanvasElement, data: ShareCardData): boolean {
  const width = 1080;
  const height = 1350;
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) return false;

  const background = token("--mjb-background", "#f8f7f4");
  const card = token("--mjb-card", "#ffffff");
  const foreground = token("--mjb-foreground", "#252b27");
  const muted = token("--mjb-muted-foreground", "#5e665f");
  const primary = token("--mjb-primary", "#315f4c");
  const border = token("--mjb-border", "#dcded5");

  ctx.fillStyle = background;
  ctx.fillRect(0, 0, width, height);
  ctx.fillStyle = card;
  ctx.strokeStyle = border;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.roundRect(64, 64, width - 128, height - 128, 28);
  ctx.fill();
  ctx.stroke();

  ctx.fillStyle = primary;
  ctx.font = '600 34px "Segoe UI", "Microsoft YaHei", sans-serif';
  ctx.fillText(data.brand, 120, 160);

  ctx.fillStyle = foreground;
  ctx.font = '600 62px "Segoe UI", "Microsoft YaHei", sans-serif';
  const titleLines = wrap(ctx, data.title, width - 240).slice(0, 3);
  let y = 280;
  for (const line of titleLines) {
    ctx.fillText(line, 120, y);
    y += 82;
  }

  if (data.score != null) {
    const scoreText = String(data.score);
    ctx.fillStyle = primary;
    ctx.font = '700 150px "Segoe UI", "Microsoft YaHei", sans-serif';
    const scoreWidth = ctx.measureText(scoreText).width;
    ctx.fillText(scoreText, 120, y + 100);
    ctx.fillStyle = muted;
    ctx.font = '400 40px "Segoe UI", "Microsoft YaHei", sans-serif';
    ctx.fillText(`/ 100 ${data.scoreLabel}`, 120 + scoreWidth + 32, y + 90);
    y += 200;
  }

  ctx.fillStyle = muted;
  ctx.font = '400 34px "Segoe UI", "Microsoft YaHei", sans-serif';
  for (const text of data.lines.slice(0, 6)) {
    const wrapped = wrap(ctx, text, width - 260).slice(0, 3);
    for (const line of wrapped) {
      ctx.fillText(line, 120, y);
      y += 54;
    }
    y += 18;
    if (y > height - 260) break;
  }

  ctx.strokeStyle = border;
  ctx.beginPath();
  ctx.moveTo(120, height - 220);
  ctx.lineTo(width - 120, height - 220);
  ctx.stroke();

  ctx.fillStyle = muted;
  ctx.font = '400 30px "Segoe UI", "Microsoft YaHei", sans-serif';
  ctx.fillText(data.footer, 120, height - 160);
  ctx.fillText(new Date().toLocaleDateString(), 120, height - 108);
  return true;
}

export function shareFileName(): string {
  return `mianjingbao-${new Date().toISOString().slice(0, 10)}.png`;
}