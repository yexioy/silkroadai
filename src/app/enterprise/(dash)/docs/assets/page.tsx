/**
 * 企业门户素材库文档页(2026-07-29)—— 从主接入文档拆出独立成页。
 * 素材托管(2026-08-17 起):cn/global/promax 三渠道 + 全渠道真人素材(LivenessFace)= 平台库
 * (R2 + user_id 行级归属,2026-08-06 v3);2026-09-22 起火山渠道也统一走平台库(筷子私域库已停用)。
 * 静态 JSX(镜像主 docs 模式)。
 */
export const dynamic = 'force-dynamic';

export const metadata = { title: 'Seedance 企业端口 · 素材库文档' };

const BASE = process.env.ENTERPRISE_BASE_URL || 'http://207.57.166.33';
// 兼容入口:上域名前的裸 IP,现有客户继续可用(保留,不强制迁移)。
const LEGACY_BASE = 'http://207.57.166.33';

function Code({ children }: { children: string }) {
    return <code className="rounded bg-gray-100 px-1 py-0.5 font-mono text-[13px]">{children}</code>;
}

function Pre({ children }: { children: string }) {
    return (
        <pre className="overflow-x-auto rounded-lg bg-gray-900 p-4 text-[13px] leading-relaxed text-gray-100">
            {children}
        </pre>
    );
}

function Section({ id, title, children }: { id: string; title: string; children: React.ReactNode }) {
    return (
        <section id={id} className="scroll-mt-4 rounded-xl border border-gray-200 bg-white p-6">
            <h2 className="mb-4 text-base font-semibold text-gray-900">{title}</h2>
            <div className="space-y-3 text-sm leading-relaxed text-gray-700">{children}</div>
        </section>
    );
}

function Th({ children }: { children: React.ReactNode }) {
    return (
        <th className="border-b border-gray-200 py-1.5 pr-4 text-left text-xs font-medium text-gray-500">{children}</th>
    );
}

function Td({ children }: { children: React.ReactNode }) {
    return <td className="border-b border-gray-100 py-2 pr-4 align-top">{children}</td>;
}

export default function EnterpriseAssetsDocsPage() {
    return (
        <div className="space-y-5">
            <div className="flex items-center justify-between rounded-xl border border-gray-200 bg-white p-4 text-sm">
                <span className="font-medium text-gray-900">素材库文档</span>
                <a href="/enterprise/docs" className="text-blue-600 hover:underline">
                    ← 返回接入文档(视频 / 火山渠道)
                </a>
            </div>

            <Section id="overview" title="1. 概述">
                <p>
                    素材库用于集中管理生成要用的参考图/视频/音频:上传一次,在任意生成请求中用素材 ID
                    反复引用,并可打组管理(对标火山方舟素材库 API)。两种用法:
                </p>
                <ul className="list-disc space-y-1 pl-5">
                    <li>
                        <b>控制台</b>:「素材库」页上传本地文件、建组、改名、删除、一键复制素材 ID;
                    </li>
                    <li>
                        <b>API</b>:<Code>{`POST ${BASE}/api?Action=<action>&Version=2024-01-01&ns=asset_manager`}</Code>
                        ,JSON body,响应为 <Code>{`{ResponseMetadata, Result}`}</Code> 结构。路径 <Code>/api</Code>、
                        <Code>/api/</Code>、<Code>/?Action=…</Code>
                        (火山官方根路径形态,SDK 只换 endpoint 即可)三种写法等价。
                    </li>
                    <li>
                        <b>Base URL</b>:主域名(推荐,受信 HTTPS)<Code>{BASE}</Code>;兼容裸 IP(旧客户保留){' '}
                        <Code>{LEGACY_BASE}</Code>。
                    </li>
                </ul>
                <p className="font-medium text-gray-900">鉴权(两种,任选其一):</p>
                <ul className="list-disc space-y-1 pl-5">
                    <li>
                        <b>Bearer</b>:<Code>Authorization: Bearer sk-ent-…</Code>(与视频接口同一把密钥);
                    </li>
                    <li>
                        <b>火山 AK/SK 签名</b>(SignerV4):兼容火山官方 SDK / 脚本,在「API 密钥」页生成 AK/SK ——
                        签名方式见{' '}
                        <a href="/enterprise/docs#volc" className="text-blue-600 hover:underline">
                            接入文档「火山渠道」
                        </a>
                        。
                    </li>
                </ul>
            </Section>

            <Section id="limits" title="1.5 媒体要求(上传即校验)">
                <p>
                    上传时按<b>火山官方素材要求</b>校验,不合格直接 400 并说明原因(不会先收下、到生成时才失败):
                </p>
                <ul className="list-disc space-y-1 pl-5">
                    <li>
                        <b>图片</b>:JPEG / PNG / WebP / BMP / TIFF / GIF;&lt;30MB;宽高均在 <b>300–6000px</b>
                        (开区间);宽高比 <b>0.4–2.5</b>(开区间)。
                    </li>
                    <li>
                        <b>视频</b>:MP4 / MOV;≤50MB;时长 <b>2–15 秒</b>;宽高 300–6000px;宽高比 0.4–2.5;总像素{' '}
                        <b>409,600–2,086,876</b>;帧率 <b>24–60 FPS</b>。
                    </li>
                    <li>
                        <b>音频</b>:MP3 / WAV;≤15MB;时长 <b>2–15 秒</b>。
                    </li>
                    <li>
                        名称长度 ≤64 字符,描述 ≤300 字符(素材组同)。一次请求有多条不合规时,<Code>Message</Code>{' '}
                        内按换行符逐条列出。
                    </li>
                </ul>
            </Section>

            <Section id="reference" title="2. 生成中引用(核心用法)">
                <p>
                    素材 ID(<Code>asset-…</Code>)可放进任意媒体字段;素材组 ID(<Code>group-…</Code>)放进{' '}
                    <Code>images</Code> 数组按序展开为组内全部成员。
                </p>
                <Pre>{`{"model":"seedance-2-0","prompt":"…","images":["asset-20260719153358-db513a"]}
{"model":"seedance-2-0","prompt":"…","first_frame":"asset-20260719153358-db513a"}
{"model":"seedance-2-0-fast","prompt":"…","images":["group-20260719153506-b945c6"]}`}</Pre>
            </Section>

            <Section id="actions" title="3. Action 一览">
                <p className="text-gray-600">公共参数:query 里 Action 必填、Version=2024-01-01、ns=asset_manager。</p>
                <div className="overflow-x-auto">
                    <table className="w-full text-sm">
                        <thead>
                            <tr>
                                <Th>Action</Th>
                                <Th>请求体</Th>
                                <Th>返回 Result</Th>
                            </tr>
                        </thead>
                        <tbody>
                            <tr>
                                <Td>
                                    <Code>CreateAsset</Code>
                                </Td>
                                <Td>
                                    AssetType(Image/Video/Audio,对齐火山官方;大小写均兼容)、URL(公网直链)、Name?(≤64,缺省取
                                    URL 文件名)、Description?、GroupId?
                                </Td>
                                <Td>{`{Id:"asset-…"}`}(URL/详情经 GetAsset 查)</Td>
                            </tr>
                            <tr>
                                <Td>
                                    <Code>GetAsset</Code>
                                </Td>
                                <Td>Id</Td>
                                <Td>素材详情(Name/AssetType/URL/Bytes/GroupId/CreatedAt)</Td>
                            </tr>
                            <tr>
                                <Td>
                                    <Code>UpdateAsset</Code>
                                </Td>
                                <Td>Id、Name?、Description?。仅非固定组可用 GroupId 换组或传 null 解组</Td>
                                <Td>{`{Id}`}</Td>
                            </tr>
                            <tr>
                                <Td>
                                    <Code>DeleteAsset</Code>
                                </Td>
                                <Td>Id</Td>
                                <Td>{`{}`}(引用它的后续生成会报素材不存在)</Td>
                            </tr>
                            <tr>
                                <Td>
                                    <Code>ListAssets</Code>
                                </Td>
                                <Td>
                                    Filter（GroupType、GroupIds?、Name?、Statuses?）、AssetType?、GroupId? 和分页参数
                                </Td>
                                <Td>{`{Items:[…], NextToken?} 或页码结果`}</Td>
                            </tr>
                            <tr>
                                <Td>
                                    <Code>CreateAssetGroup</Code>
                                </Td>
                                <Td>Name(≤64)、Description?(≤300)、GroupType?(AIGC 默认 / LivenessFace 真人)</Td>
                                <Td>{`{Id:"group-…"}`}</Td>
                            </tr>
                            <tr>
                                <Td>
                                    <Code>GetAssetGroup</Code>
                                </Td>
                                <Td>Id</Td>
                                <Td>组详情、AssetCount 和 CascadeDelete</Td>
                            </tr>
                            <tr>
                                <Td>
                                    <Code>UpdateAssetGroup</Code>
                                </Td>
                                <Td>Id、Name?、Description?</Td>
                                <Td>{`{Id}`}</Td>
                            </tr>
                            <tr>
                                <Td>
                                    <Code>DeleteAssetGroup</Code>
                                </Td>
                                <Td>Id</Td>
                                <Td>{`{}`}（删除前请核对 CascadeDelete）</Td>
                            </tr>
                            <tr>
                                <Td>
                                    <Code>ListAssetGroups</Code>
                                </Td>
                                <Td>Filter（GroupType、GroupIds?、Name?）和分页参数</Td>
                                <Td>{`{Items:[…], NextToken?} 或页码结果`}</Td>
                            </tr>
                        </tbody>
                    </table>
                </div>
                <p>
                    参数名区分大小写。请使用 <Code>GroupId</Code>、<Code>AssetType</Code> 和 <Code>URL</Code>。
                    取建组响应中的 <Code>Result.Id</Code> 作为组号，<Code>Filter.GroupIds</Code>{' '}
                    只接受字符串数组。无组号时请省略该字段。
                </p>
                <p>
                    <b>删除前先确认组的规则。</b> 已开通火山的账号新建的组为固定组。通过
                    <Code>GetAssetGroup</Code> 或 <Code>ListAssetGroups</Code> 查询，
                    <Code>CascadeDelete=true</Code>{' '}
                    表示删除组会同时删除组内所有素材，无法恢复。创建素材时指定该组，之后不能移入、移出或解组。
                    <Code>CascadeDelete=false</Code> 的旧组和普通组仍可换组，删除组后素材保留为未分组。
                    更新名称或描述时请勿传 <Code>AssetType</Code>、<Code>URL</Code>。
                </p>
                <p>
                    <b>两种列表接口均支持下列分页方式。</b> 已开通火山的账号须传
                    <Code>Filter.GroupType</Code>，虚拟组填 <Code>AIGC</Code>，真人组填 <Code>LivenessFace</Code>。
                    两种分页参数混用会返回 400。
                </p>
                <ul className="list-disc space-y-1 pl-5">
                    <li>
                        游标分页首次传 <Code>MaxResults</Code>（1 到 100）。后续将上次返回的{' '}
                        <Code>Result.NextToken</Code>
                        原样传给 <Code>NextToken</Code>
                        ，保持项目与筛选条件一致，直到响应省略该字段。火山账号不传分页参数时默认使用游标分页，每页 10
                        条。
                    </li>
                    <li>
                        页码分页同时传 <Code>PageNumber</Code> 和 <Code>PageSize</Code>，分别为从 1 开始的整数和 1 到
                        100 的整数。 返回 Items、TotalCount、PageNumber、PageSize。火山账号翻阅超过 20000 条请使用游标。
                        其他账号未指定分页时仍返回第 1 页，每页 20 条，并保留 Total。
                    </li>
                </ul>
                <p>
                    <Code>CreateAsset</Code> 每次下载最多等待 120 秒，包含接收完整文件的时间。
                    下载超时、连接中断或源站临时出错时，平台会自动重新下载一次。建议客户端将读取超时设为 300
                    秒，并确保链接在此期间有效。
                </p>
                <p>
                    若两次下载均未成功，请查看 <Code>ResponseMetadata.Error</Code>。下载超时返回
                    <Code>504 AssetDownloadTimeout</Code>，其他临时下载故障返回 <Code>502 AssetDownloadFailed</Code>。
                    可稍后重试或在控制台上传本地文件。链接无效、无权访问或文件不符合要求时，请先修正素材再提交。
                </p>
            </Section>

            <Section id="example" title="4. 建组、上传素材、查询并引用">
                <Pre>{`# 建素材组
curl -X POST "${BASE}/api?Action=CreateAssetGroup&Version=2024-01-01&ns=asset_manager" \\
  -H "Authorization: Bearer sk-ent-…" -H "Content-Type: application/json" \\
  -d '{"Name":"主角参考组"}'
# → Result.Id = "group-…"

# 注册素材(URL 需公网可抓;本地文件请在控制台「素材库」页直接上传)
curl -X POST "${BASE}/api?Action=CreateAsset&Version=2024-01-01&ns=asset_manager" \\
  -H "Authorization: Bearer sk-ent-…" -H "Content-Type: application/json" \\
  -d '{"GroupId":"group-…","AssetType":"Image","URL":"https://…/hero.png","Name":"主角图"}'
# → Result.Id = "asset-…"

# 游标分页查询素材
curl -X POST "${BASE}/api?Action=ListAssets&Version=2024-01-01&ns=asset_manager" \\
  -H "Authorization: Bearer sk-ent-…" -H "Content-Type: application/json" \\
  -d '{"Filter":{"GroupType":"AIGC","GroupIds":["group-…"]},"MaxResults":10}'

# 生成里引用整组
curl -X POST ${BASE}/v1/video/generations \\
  -H "Authorization: Bearer sk-ent-…" -H "Content-Type: application/json" \\
  -d '{"model":"seedance-2-0","prompt":"主角在雨中行走","images":["group-…"]}'`}</Pre>
                <p>
                    配额:默认 500 个素材 / 总量 5GB / 单文件
                    100MB(需扩容联系对接人)。素材托管在平台对象存储,长期有效(区别于成片直链 24h)。
                </p>
            </Section>

            <Section id="volc-channel-assets" title="4.5 火山渠道的素材库">
                <p>火山渠道的素材由平台托管。请特别留意上文的固定组、必填筛选条件和分页规则。</p>
                <ul className="list-disc space-y-1 pl-5">
                    <li>
                        <b>
                            <Code>CreateAsset</Code> 同步入库,返回即 <Code>Active</Code>
                        </b>
                        —— 不再需要轮询 <Code>GetAsset</Code> 等待就绪;素材链接无效或尺寸不合规会直接返回 400
                        并说明原因。
                    </li>
                    <li>
                        <b>素材 URL 为平台直链,长期有效</b>(不再是 12 小时过期的签名链),可以缓存。
                    </li>
                    <li>
                        <b>2026-09-22 之前在火山私域库创建的素材 / 素材组编号已失效</b>,请重新 <Code>CreateAsset</Code>
                        。此后创建的编号形如 <Code>asset-20260922143000-a1b2c3</Code> / <Code>group-…</Code>, 生成时用{' '}
                        <Code>asset://asset-…</Code> 引用,与其它渠道相同。
                    </li>
                </ul>
                <p>
                    组类型仅支持 <Code>AIGC</Code> 与 <Code>LivenessFace</Code>;<Code>SortBy</Code> /{' '}
                    <Code>SortOrder</Code> 接受但忽略。真人素材见下一节。
                </p>
            </Section>

            <Section id="volc-assets" title="5. 真人素材(LivenessFace 分组)">
                <p>
                    <b>
                        真人素材(<Code>{`"GroupType":"LivenessFace"`}</Code> 分组)始终由平台托管
                    </b>
                    ,与鉴权方式、渠道无关 —— <b>全部渠道</b>(国内 / 海外 / proMax / 火山)生成时均可用{' '}
                    <Code>asset://素材ID</Code> 引用,素材 URL 为平台直链(长期有效)。
                </p>
                <ul className="list-disc space-y-1 pl-5">
                    <li>
                        建组时传 <Code>{`"GroupType":"LivenessFace"`}</Code> 即真人素材组(缺省 <Code>AIGC</Code>
                        );列表对齐火山官方语义 —— <b>缺省只列 AIGC</b>,查真人组/素材须显式传{' '}
                        <Code>Filter.GroupType</Code> 为 <Code>LivenessFace</Code>。
                    </li>
                    <li>
                        真人视觉认证流程(火山渠道)见{' '}
                        <a href="/enterprise/docs#realperson" className="text-blue-600 hover:underline">
                            接入文档「火山渠道 · 真人认证」
                        </a>
                        。
                    </li>
                    <li>Action 契约与上表一致;素材 URL 为平台直链(长期有效)。</li>
                </ul>
            </Section>
        </div>
    );
}
