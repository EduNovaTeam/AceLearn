import { streamAnswer } from '../learning/transport.js'
import { LearningStore } from '../storage/learning-store.js'
import { loadPdf, PdfMaterials } from './document.js'
import { prepareMaterials } from './prepare.js'
import { SessionCoordinator } from '../learning/sessions.js'

/** 渲染一份 PPT / Word 课件。 */
export async function loadOffice(blob, kind) {
  if (blob.size === 0) throw new Error('课件文件为空。')
  // @vue-office（含 echarts / d3）体积较大，只在打开 PPT / Word 时加载。
  const { OfficeDocument, OfficeMaterials } = await import('../documents/office.js')
  const office = await OfficeDocument.render(blob, kind)
  return { office, materials: new OfficeMaterials(office) }
}

/** 学习区：单用户本地应用，数据保存在本机服务端数据库。 */
export function createSessionCoordinator() {
  return new SessionCoordinator(new LearningStore(), {
    stream: streamAnswer,
    load: async (blob, kind) => {
      if (kind === 'pdf') {
        const pdf = await loadPdf(blob)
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
