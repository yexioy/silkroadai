import type { SeedanceVariant, SeedanceModelSpec } from './cn-adapter';

// 点分名是企业门户任务行的稳定标识。渠道、预估和最终扣费都从这里取档位。
// 2.6 复用 2.5 的费率和折扣，分辨率、样片、时长默认值则按具体模型区分。
export const VOLC_MODEL = 'doubao-seedance-2.0';
export const VOLC_26 = 'doubao-seedance-2.6';
export const VOLC_26_BASE = 'doubao-seedance-2-6';

interface VolcModel {
    upstream: string;
    variant: SeedanceVariant;
    resolutions?: readonly SeedanceModelSpec['resolution'][];
    defaultDuration?: -1;
}

export const VOLC_MODELS: Record<string, VolcModel> = {
    [VOLC_MODEL]: { upstream: 'doubao-seedance-2-0-260128', variant: 'pro' },
    'doubao-seedance-2.0-fast': { upstream: 'doubao-seedance-2-0-fast-260128', variant: 'fast' },
    'doubao-seedance-2.0-mini': { upstream: 'doubao-seedance-2-0-mini-260615', variant: 'mini' },
    'doubao-seedance-2.5': { upstream: 'doubao-seedance-2-5-260628', variant: '2.5' },
    [VOLC_26]: {
        upstream: 'doubao-seedance-2-6-261215',
        variant: '2.5',
        resolutions: ['720p', '1080p', '4k'],
        defaultDuration: -1,
    },
};

export function isVolcModel(model: string): boolean {
    return Object.hasOwn(VOLC_MODELS, model.toLowerCase());
}
