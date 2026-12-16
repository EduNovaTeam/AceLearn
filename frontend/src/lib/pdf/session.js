import { streamAnswer } from '../learning/transport.js'
import { LearningStore } from '../storage/learning-store.js'
import { loadPdf, PdfMaterials } from './document.js'
import { prepareMaterials } from './prepare.js'
import { SessionCoordinator } from '../learning/sessions.js'
import { readingSettings } from '../learning/reading-settings.js'
import { useAppSettings } from '@/composables/useAppSettings.js'

const { settings } = useAppSettings()
/** Markdown heading depth at the time of each request (「设置 → 阅读」 can change while a session is open). */
const headingDepth = () => readingSettings(settings.value).markdownHeadingDepth

/** 渲染一份 PPT / Word 课件。 */
export async function loadOffice(blob, kind) {
  if (blob.size === 0) throw new Error('课件文件为空。')
  // @vue-office（含 echarts / d3）体积较大，只在打开 PPT / Word 时加载。
  const { OfficeDocument, OfficeMaterials } = await import('../documents/office.js')
  const office = await OfficeDocument.render(blob, kind)
  return { office, materials: new OfficeMaterials(office) }
}

/** 学习区：单用户本地应用，数据保存在本机服务端数据库。 */
export function createSessionCoordinator(requestPassword) {
  return new SessionCoordinator(new LearningStore(), {
    stream: streamAnswer,
    load: async (blob, kind, fileName) => {
      if (kind === 'md') {
        if (blob.size === 0) throw new Error('课件文件为空。')
        const { MarkdownDocument, prepareMarkdown } = await import('../documents/markdown.js')
        const markdown = await MarkdownDocument.render(blob)
        return {
          totalPages: markdown.pageCount,
          materials: {
            prepare: (snapshot, signal, range) => prepareMarkdown(markdown, snapshot, signal, range, headingDepth()),
            destroy: () => markdown.destroy(),
            attach: (sessionId) => markdown.attach(sessionId),
            view: { kind, office: markdown },
          },
        }
      }
      if (kind === 'pdf') {
        const pdf = await loadPdf(blob, requestPassword, fileName)
        if (!pdf) return null
        const materials = new PdfMaterials(pdf)
        return {
          totalPages: pdf.numPages,
          materials: {
            prepare: (snapshot, signal, range) => prepareMaterials(materials, snapshot, signal, range),
            destroy: () => materials.destroy(),
            view: { kind, pdf },
          },
        }
      }
      const { office, materials } = await loadOffice(blob, kind)
      return {
        totalPages: office.pageCount,
        materials: {
          prepare: (snapshot, signal, range) => prepareMaterials(materials, snapshot, signal, range),
          destroy: () => materials.destroy(),
          view: { kind, office },
        },
      }
    },
  })
}
