/**
 * 企业门户 /enterprise/docs SSR smoke —— 火山渠道章节的模型矩阵。
 * 同 models-page / pay-form 的 renderToString 浅渲染模式;页面是纯静态 JSX,无需 mock。
 */
import { describe, expect, it } from 'vitest';
import { renderToString } from 'react-dom/server';

import EnterpriseDocsPage from '@/app/enterprise/(dash)/docs/page';
import { isVolcModelWithdrawn, VOLC_MODELS, VOLC_RESOLUTIONS } from '@/lib/seedance/volc-adapter';

describe('/enterprise/docs 火山渠道章节', () => {
    const html = renderToString(<EnterpriseDocsPage />);

    it('文档用【火山原生 Model ID】;五档全在售(2026-09-22 换上游后 fast/mini 恢复),不再写「暂停服务」', () => {
        // 2026-08-26 客户要求:模型名直接用上游原生的,不要我们发明的点分名。
        for (const upstream of Object.values(VOLC_MODELS).map((m) => m.upstream)) {
            expect(html).toContain(upstream);
        }
        expect(Object.keys(VOLC_MODELS).some(isVolcModelWithdrawn)).toBe(false);
        expect(html).not.toContain('暂停服务');
    });

    it('分辨率矩阵与适配器的实际门控一致(文档不漂移)', () => {
        // 2.5 = 480p/720p/1080p(上游 v1.2 放开 1080p),仍无 4k，2.6 支持 4k —— 与 VOLC_RESOLUTIONS 同源
        expect(VOLC_RESOLUTIONS['2.5']).toEqual(['480p', '720p', '1080p']);
        expect(VOLC_RESOLUTIONS['2.5']).not.toContain('4k');
        expect(VOLC_MODELS['doubao-seedance-2.6'].resolutions).toEqual(['720p', '1080p', '4k']);
        expect(html).toContain('70 / 77 / 31');
        expect(html).toContain('42 / 46 / 19');
        expect(html).toContain('omni_reference_task_type');
        expect(html).toContain('排队和执行期间均不支持取消');
        expect(html).not.toMatch(/kuaizi|kz26:|unified26:|ENTERPRISE_(KUAIZI|VOLC_26)/i);
        expect(VOLC_RESOLUTIONS.pro).toContain('4k');
        expect(VOLC_RESOLUTIONS.fast).not.toContain('4k');
        expect(html).toContain('480p / 720p / 1080p / 4k');
        expect(html).toContain('4~30 或 -1');
        expect(html).toContain('480p / 720p / 1080p');
        // 2.5 首帧/首尾帧任务的 adaptive 约束必须写进文档(上游创建时同步拒)
        expect(html).toContain('adaptive');
    });

    // 2026-08-19 原生化:任务 id 本身就是火山官方任务号了 —— 既没有 vendor_task_id 字段,
    // 也没有「渠道侧原始 id」响应头。文档里不能再提这两样,否则客户去找一个不存在的字段。
    it('不再出现 vendor_task_id / 渠道侧原始 id 响应头', () => {
        expect(html).not.toContain('vendor_task_id');
        expect(html).not.toContain('X-Silkroadai-Vendor-Task-Id');
    });

    // 2026-09-09:任务号改为提交秒回、平台全程有效 —— 文档不再宣称「即火山官方号/可对账」,
    // 也不能再写「提交会等上游受理」(会误导客户以为提交是阻塞的)。
    it('写明任务号提交秒回 + 平台全程有效,不再宣称等上游受理', () => {
        expect(html).toContain('提交秒回');
        expect(html).toContain('全程有效');
        expect(html).not.toContain('即火山官方任务号');
        expect(html).not.toContain('提交会等上游受理后再返回');
    });

    it('海外版 global 2.5 在文档里,且写明费率=proMax 2.5(不同于国内版 2.5)', () => {
        expect(html).toContain('seedance-2-5-global');
        expect(html).toContain('不同于国内版 seedance-2-5');
    });

    // 2026-08-26 客户实测报障的三条,文档都要写清楚,否则同样的问题会再来一遍。
    it('写明 ratio 省略规则、火山 2.6 参数约束与校验错误的追踪方式', () => {
        expect(html).toContain('不传就是「不指定」');
        expect(html).toContain('service_tier');
        expect(html).toContain('不支持');
        expect(html).toContain('flex');
        expect(html).toContain('25 + 4n');
        expect(html).toContain('X-Request-Id');
        expect(html).toContain('ResponseMetadata.RequestId');
        expect(html).not.toContain('火山官方参数一律透传');
        // duration:-1 完成后要回显真实秒数(2026-08-26 客户报障)
        expect(html).toContain('模型实际选定的秒数');
        expect(html).toContain('bitrate_mode');
        expect(html).toContain('camera_fixed');
    });

    // 2026-10-08 样片模式(火山官方 draft / draft_task):创建参数 + 正片引用形状 + 沿用语义都要写进文档。
    it('写明样片模式:draft 创建参数 + draft_task 正片引用 + 参数沿用', () => {
        expect(html).toContain('样片模式');
        expect(html).toContain('draft_task');
        expect(html).toContain('自动沿用样片');
        expect(html).toContain('draft_task_id');
    });
});
