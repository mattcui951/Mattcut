import { titleStyle, type TextCue } from './titles'

const defaults = titleStyle({ id: '', kind: 'caption', start: 0, end: 1, text: '' })

const standard = {
  font: defaults.font,
  size: defaults.size,
  color: defaults.color,
  backplate: defaults.backplate,
  effect: defaults.effect,
  outlineEnabled: defaults.outlineEnabled,
  outlineColor: defaults.outlineColor,
  outlineWidth: defaults.outlineWidth,
  shadowEnabled: defaults.shadowEnabled,
  shadowColor: defaults.shadowColor,
  shadowOpacity: defaults.shadowOpacity,
  shadowBlur: defaults.shadowBlur,
  shadowDistance: defaults.shadowDistance,
  shadowAngle: defaults.shadowAngle,
  letterSpacing: defaults.letterSpacing,
  lineSpacing: defaults.lineSpacing,
}

function template(name: string, category: string, style: Partial<typeof standard> = {}) {
  return { name, category, style: { ...standard, ...style } }
}

export const captionTemplates = {
  standard: template('Standard', 'Clean'),
  soft: template('Soft shadow', 'Clean', { backplate: false, shadowEnabled: true, shadowBlur: 28 }),
  outlined: template('High contrast', 'Bold', { size: 6, backplate: false, outlineEnabled: true, outlineWidth: 18 }),
  golden: template('Gold', 'Bold', {
    size: 6, color: '#ffdf66', backplate: false, outlineEnabled: true, shadowEnabled: true,
  }),
  editorial: template('Editorial', 'Lyrics', {
    font: 'Serif', size: 6, color: '#fff5dd', backplate: false, shadowEnabled: true, letterSpacing: 8,
  }),
  mint: template('Mint mono', 'Lyrics', {
    font: 'Mono', size: 5, color: '#a7ffdd', backplate: false, outlineEnabled: true, letterSpacing: 5,
  }),
}

export type CaptionTemplateId = keyof typeof captionTemplates
