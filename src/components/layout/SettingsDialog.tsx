import { useEffect, useRef, useState } from 'react';
import {
  Info,
  Palette,
  Settings2,
  X,
  Globe,
  ExternalLink,
  CheckCircle2,
  AlertCircle,
  Sparkles,
  Loader2,
  Plus,
  Trash,
  Check,
  RefreshCw,
  Cpu,
} from 'lucide-react';
import { useAppStore } from '../../stores/app-store';
import { useAiStore } from '../../stores/ai-store';
import type { AiFormatInfo, AiProfile, AiProfileView } from '../../types';
import * as api from '../../services/api';

interface SettingsDialogProps {
  onClose: () => void;
  /** Opens the on-demand account connection dialog. */
  onOpenConnect?: () => void;
}

type Section = 'general' | 'appearance' | 'ai' | 'about';

const SECTIONS: { id: Section; label: string; icon: typeof Settings2 }[] = [
  { id: 'general', label: '通用', icon: Settings2 },
  { id: 'appearance', label: '外观', icon: Palette },
  { id: 'ai', label: 'AI', icon: Sparkles },
  { id: 'about', label: '关于', icon: Info },
];

export function SettingsDialog({ onClose, onOpenConnect }: SettingsDialogProps) {
  const settings = useAppStore((s) => s.settings);
  const updateSettings = useAppStore((s) => s.updateSettings);
  const auth = useAppStore((s) => s.auth);
  const workspace = useAppStore((s) => s.workspace);
  const logout = useAppStore((s) => s.logout);

  const [section, setSection] = useState<Section>('general');
  const [maxWidth, setMaxWidth] = useState(settings.editorMaxWidth);
  const [autoSave, setAutoSave] = useState(settings.autoSaveDelayMs);
  const [fontSize, setFontSize] = useState(settings.editorFontSize ?? 16);
  const [spellCheck, setSpellCheck] = useState(settings.editorSpellCheck ?? false);
  const [assetPlacement, setAssetPlacement] = useState<'repo' | 'alongside'>(
    settings.assetPlacement ?? 'repo',
  );
  const [closeToTray, setCloseToTray] = useState(settings.closeToTray ?? true);
  // Theme/layout are applied immediately (so the user can preview them). A
  // cancel must put the original values back instead of leaving a half-applied
  // appearance change behind.
  const initialTheme = useRef(settings.theme);
  const initialLayout = useRef(settings.editorLayout);

  const cancel = () => {
    if (
      settings.theme !== initialTheme.current ||
      settings.editorLayout !== initialLayout.current
    ) {
      void updateSettings({
        theme: initialTheme.current,
        editorLayout: initialLayout.current,
      });
    }
    onClose();
  };

  const save = async () => {
    const saved = await updateSettings({
      editorMaxWidth: maxWidth,
      autoSaveDelayMs: autoSave,
      editorFontSize: fontSize,
      editorSpellCheck: spellCheck,
      assetPlacement,
      closeToTray,
    });
    if (saved) onClose();
  };

  return (
    <div
      className="fixed inset-x-0 bottom-0 top-12 z-50 flex items-center justify-center bg-black/35"
      onClick={cancel}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="设置"
        className="gp-dialog flex h-[720px] w-[1040px] max-h-[92vh] max-w-[94vw] overflow-hidden rounded-lg border shadow-2xl"
        style={{ background: 'var(--gp-bg)', borderColor: 'var(--gp-border)' }}
        onClick={(event) => event.stopPropagation()}
      >
        {/* Section navigation */}
        <div
          className="flex w-52 shrink-0 flex-col border-r px-2.5 py-3.5"
          style={{ borderColor: 'var(--gp-border)', background: 'var(--gp-bg-muted)' }}
        >
          <div
            className="mb-3 px-2 text-base font-semibold"
            style={{ color: 'var(--gp-text)' }}
          >
            设置
          </div>
          {SECTIONS.map((item) => {
            const Icon = item.icon;
            const active = section === item.id;
            return (
              <button
                key={item.id}
                className="mb-1 flex items-center gap-2.5 rounded px-2.5 py-2 text-left text-[13px]"
                style={{
                  background: active ? 'var(--gp-accent-soft)' : 'transparent',
                  color: active ? 'var(--gp-accent)' : 'var(--gp-text)',
                }}
                onClick={() => setSection(item.id)}
              >
                <Icon size={15} />
                {item.label}
              </button>
            );
          })}
        </div>

        {/* Content */}
        <div className="flex min-w-0 flex-1 flex-col">
          <div
            className="flex shrink-0 items-center justify-between border-b px-6 py-3.5"
            style={{ borderColor: 'var(--gp-border)' }}
          >
            <h2 className="text-base font-semibold" style={{ color: 'var(--gp-text)' }}>
              {SECTIONS.find((s) => s.id === section)?.label}
            </h2>
            <button
              className="rounded p-1.5"
              style={{ color: 'var(--gp-text-muted)' }}
              onClick={cancel}
              title="关闭"
            >
              <X size={17} />
            </button>
          </div>

          <div className="min-h-0 flex-1 overflow-auto px-6 py-5">
            {section === 'general' && (
              <div className="space-y-5">
                <Group title="编辑器">
                  <Row
                    label={`编辑区最大宽度：${maxWidth}px`}
                    description="正文区域的宽度上限，过宽会影响阅读舒适度"
                  >
                    <input
                      type="range"
                      min={560}
                      max={1100}
                      step={20}
                      value={maxWidth}
                      onChange={(event) => setMaxWidth(Number(event.target.value))}
                      className="w-40"
                      style={{ accentColor: 'var(--gp-accent)' }}
                    />
                  </Row>
                  <Row
                    label={`自动保存延迟：${autoSave}ms`}
                    description="停止输入后多久写入磁盘"
                  >
                    <input
                      type="range"
                      min={200}
                      max={2000}
                      step={100}
                      value={autoSave}
                      onChange={(event) => setAutoSave(Number(event.target.value))}
                      className="w-40"
                      style={{ accentColor: 'var(--gp-accent)' }}
                    />
                  </Row>
                  <Row
                    label="粘贴图片存放位置"
                    description="仓库统一目录，或放在当前文档旁边"
                  >
                    <select
                      className="rounded border px-2 py-1 text-xs outline-none"
                      style={{
                        background: 'var(--gp-bg)',
                        borderColor: 'var(--gp-border)',
                        color: 'var(--gp-text)',
                      }}
                      value={assetPlacement}
                      onChange={(event) =>
                        setAssetPlacement(event.target.value as 'repo' | 'alongside')
                      }
                    >
                      <option value="repo">assets/images（仓库级）</option>
                      <option value="alongside">文档旁 /assets</option>
                    </select>
                  </Row>
                  <Row
                    label={`正文字号：${fontSize}px`}
                    description="所见即所得编辑区的基础字号"
                  >
                    <input
                      type="range"
                      min={14}
                      max={22}
                      step={1}
                      value={fontSize}
                      onChange={(event) => setFontSize(Number(event.target.value))}
                      className="w-40"
                      style={{ accentColor: 'var(--gp-accent)' }}
                    />
                  </Row>
                  <Row label="拼写检查" description="使用系统/浏览器拼写检查（中文支持因环境而异）">
                    <input
                      type="checkbox"
                      checked={spellCheck}
                      onChange={(event) => setSpellCheck(event.target.checked)}
                      style={{ accentColor: 'var(--gp-accent)' }}
                    />
                  </Row>
                </Group>

                <Group title="窗口">
                  <Row
                    label="关闭窗口时隐藏到托盘"
                    description="关闭后应用继续在托盘运行；取消勾选则点击关闭即退出"
                  >
                    <input
                      type="checkbox"
                      checked={closeToTray}
                      onChange={(event) => setCloseToTray(event.target.checked)}
                      style={{ accentColor: 'var(--gp-accent)' }}
                    />
                  </Row>
                </Group>

                <Group title="账号与连接">
                  {auth.accounts.length === 0 && (
                    <div
                      className="px-4 py-3 text-sm"
                      style={{ color: 'var(--gp-text-muted)' }}
                    >
                      尚未连接任何平台。不连接也可以继续编辑本地文稿。
                    </div>
                  )}
                  {auth.accounts.map((account) => (
                      <div
                        key={`${account.provider}:${account.login}`}
                        className="flex items-center gap-2 px-4 py-3"
                      >
                        <span
                          className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-xs font-bold text-white"
                          style={{
                            background: account.provider === 'github' ? '#181717' : '#c71d23',
                          }}
                        >
                          {account.login.slice(0, 1).toUpperCase()}
                        </span>
                        <div className="min-w-0 flex-1">
                          <div className="truncate text-sm" style={{ color: 'var(--gp-text)' }}>
                            {account.login}
                          </div>
                          <div className="text-xs" style={{ color: 'var(--gp-text-muted)' }}>
                            {account.provider === 'github' ? 'GitHub' : 'Gitee'}
                            {auth.account?.provider === account.provider ? ' · 当前使用' : ''}
                          </div>
                        </div>
                        <button
                          className="rounded border px-2.5 py-1.5 text-[13px]"
                          style={{ borderColor: 'var(--gp-border)', color: 'var(--gp-text)' }}
                          onClick={() => void logout(account.provider, account.login)}
                        >
                          断开
                        </button>
                      </div>
                  ))}

                  <div className="flex items-center justify-between gap-2 px-4 py-3">
                    <div
                      className="text-[13px] leading-relaxed"
                      style={{ color: 'var(--gp-text-muted)' }}
                    >
                      GitHub 由系统 Git Credential Manager 授权；Gitee 使用私人令牌。
                      凭据只保存在系统安全存储中。
                    </div>
                    {onOpenConnect && (
                      <button
                        className="shrink-0 rounded border px-2.5 py-1.5 text-[13px]"
                        style={{ borderColor: 'var(--gp-border)', color: 'var(--gp-text)' }}
                        onClick={onOpenConnect}
                      >
                        连接账号
                      </button>
                    )}
                  </div>
                </Group>
              </div>
            )}

            {section === 'appearance' && (
              <div className="space-y-5">
                <Group title="主题">
                  <div className="px-4 py-3">
                    <div className="mb-2 text-sm" style={{ color: 'var(--gp-text)' }}>
                      界面配色
                    </div>
                    <div className="flex gap-2">
                      {(['light', 'dark', 'system'] as const).map((theme) => (
                        <button
                          key={theme}
                          className="rounded border px-3 py-1.5 text-sm"
                          style={{
                            borderColor:
                              settings.theme === theme ? 'var(--gp-accent)' : 'var(--gp-border)',
                            background:
                              settings.theme === theme ? 'var(--gp-accent-soft)' : 'transparent',
                            color:
                              settings.theme === theme ? 'var(--gp-accent)' : 'var(--gp-text)',
                          }}
                          onClick={() => void updateSettings({ theme })}
                        >
                          {theme === 'light' ? '浅色' : theme === 'dark' ? '深色' : '跟随系统'}
                        </button>
                      ))}
                    </div>
                  </div>
                </Group>
                <Group title="写作版式">
                  <div className="px-4 py-3">
                    <div className="mb-2 text-sm" style={{ color: 'var(--gp-text)' }}>
                      画布密度
                    </div>
                    <div className="flex flex-wrap gap-2">
                      {(
                        [
                          { id: 'tech', label: '技术博客' },
                          { id: 'magazine', label: '刊物' },
                          { id: 'compact', label: '紧凑' },
                          { id: 'default', label: '默认' },
                        ] as const
                      ).map((preset) => (
                        <button
                          key={preset.id}
                          className="rounded border px-3 py-1.5 text-sm"
                          style={{
                            borderColor:
                              settings.editorLayout === preset.id
                                ? 'var(--gp-accent)'
                                : 'var(--gp-border)',
                            background:
                              settings.editorLayout === preset.id
                                ? 'var(--gp-accent-soft)'
                                : 'transparent',
                            color:
                              settings.editorLayout === preset.id
                                ? 'var(--gp-accent)'
                                : 'var(--gp-text)',
                          }}
                          onClick={() => void updateSettings({ editorLayout: preset.id })}
                        >
                          {preset.label}
                        </button>
                      ))}
                    </div>
                    <p className="mt-2 text-[12px]" style={{ color: 'var(--gp-text-muted)' }}>
                      技术博客适合 README / docs；刊物加大行距与标题；紧凑适合长列表校对。
                    </p>
                  </div>
                </Group>
              </div>
            )}

            {section === 'ai' && <AiSection />}

            {section === 'about' && (
              <AboutSection
                version="0.1.3"
                user={auth.account?.login ?? null}
                workspace={workspace?.root ?? null}
              />
            )}
          </div>

          {section !== 'about' && (
            <div
              className="flex shrink-0 justify-end gap-2 border-t px-6 py-3.5"
              style={{ borderColor: 'var(--gp-border)' }}
            >
              <button
                className="rounded px-4 py-2 text-sm"
                style={{ color: 'var(--gp-text-muted)' }}
                onClick={cancel}
              >
                取消
              </button>
              <button
                className="rounded px-4 py-2 text-sm text-white"
                style={{ background: 'var(--gp-accent)' }}
                onClick={() => void save()}
              >
                保存
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function Group({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section>
      <h3
        className="mb-2 text-xs font-semibold uppercase tracking-wide"
        style={{ color: 'var(--gp-text-muted)' }}
      >
        {title}
      </h3>
      <div
        className="divide-y rounded-md border"
        style={{ borderColor: 'var(--gp-border)' }}
      >
        {children}
      </div>
    </section>
  );
}

function Row({
  label,
  description,
  children,
}: {
  label: string;
  description?: string;
  children: React.ReactNode;
}) {
  return (
    <div className="flex items-center justify-between gap-4 px-4 py-3">
      <div className="min-w-0">
        <div className="text-sm" style={{ color: 'var(--gp-text)' }}>
          {label}
        </div>
        {description && (
          <div className="mt-1 text-[13px] leading-relaxed" style={{ color: 'var(--gp-text-muted)' }}>
            {description}
          </div>
        )}
      </div>
      <div className="shrink-0">{children}</div>
    </div>
  );
}

function AiSection() {
  const settings = useAppStore((s) => s.settings);
  const updateSettings = useAppStore((s) => s.updateSettings);
  const pushToast = useAppStore((s) => s.pushToast);

  const config = useAiStore((s) => s.config);
  const formats = useAiStore((s) => s.formats);
  const loadConfig = useAiStore((s) => s.loadConfig);
  const loadFormats = useAiStore((s) => s.loadFormats);
  const saveProfile = useAiStore((s) => s.saveProfile);
  const deleteProfile = useAiStore((s) => s.deleteProfile);
  const setActive = useAiStore((s) => s.setActive);

  const [selectedId, setSelectedId] = useState<string | null>(null);

  useEffect(() => {
    void loadConfig();
    void loadFormats();
  }, [loadConfig, loadFormats]);

  const profiles = config?.profiles ?? [];
  const selected = profiles.find((p) => p.id === selectedId) ?? profiles[0] ?? null;
  const activeProfile = profiles.find((p) => p.id === config?.activeProfileId) ?? null;

  const addProfile = async () => {
    const format = formats[0];
    const id = `p${Date.now()}`;
    const ok = await saveProfile({
      id,
      name: '新模型',
      format: format?.id ?? 'openai',
      baseUrl: format?.defaultBaseUrl ?? 'https://api.openai.com/v1',
      models: [],
      enabled: true,
    });
    if (ok) {
      setSelectedId(id);
    } else {
      pushToast({ kind: 'error', message: '添加模型失败' });
    }
  };

  return (
    <div className="space-y-4">
      {/* Master switch */}
      <div
        className="flex items-start justify-between gap-4 rounded-lg border px-4 py-3"
        style={{
          borderColor: settings.aiEnabled ? 'var(--gp-accent)' : 'var(--gp-border)',
          background: 'var(--gp-bg-muted)',
        }}
      >
        <div className="min-w-0">
          <div className="flex items-center gap-1.5">
            <Sparkles
              size={13}
              style={{ color: settings.aiEnabled ? 'var(--gp-accent)' : 'var(--gp-text-muted)' }}
            />
            <span className="text-sm font-semibold" style={{ color: 'var(--gp-text)' }}>
              AI 写作助手
            </span>
          </div>
          <div
            className="mt-1 text-[13px] leading-relaxed"
            style={{ color: 'var(--gp-text-muted)' }}
          >
            {settings.aiEnabled
              ? activeProfile
                ? `当前使用「${activeProfile.name}」· ${config?.activeModel ?? '未选择模型'}`
                : '已启用，但还没有可用的模型配置'
              : '开启后可在编辑器中润色、续写、翻译，并自动生成提交说明'}
          </div>
        </div>
        <button
          type="button"
          className="shrink-0 rounded-md px-3 py-1.5 text-sm font-medium"
          style={{
            background: settings.aiEnabled ? 'var(--gp-accent)' : 'var(--gp-bg-sunken)',
            color: settings.aiEnabled ? '#fff' : 'var(--gp-text)',
          }}
          onClick={() => void updateSettings({ aiEnabled: !settings.aiEnabled })}
        >
          {settings.aiEnabled ? '已启用' : '启用'}
        </button>
      </div>

      <div className="flex gap-3" style={{ height: 470 }}>
        {/* Profile list */}
        <div className="flex w-60 shrink-0 flex-col">
          <div className="mb-2 flex items-center justify-between px-0.5">
            <span
              className="text-xs font-semibold uppercase tracking-wide"
              style={{ color: 'var(--gp-text-muted)' }}
            >
              模型配置
            </span>
            <span className="text-xs" style={{ color: 'var(--gp-text-muted)' }}>
              {profiles.length}
            </span>
          </div>

          <div className="min-h-0 flex-1 space-y-1.5 overflow-auto">
            {profiles.length === 0 ? (
              <div
                className="rounded-lg border border-dashed px-3 py-8 text-center text-[13px] leading-relaxed"
                style={{ borderColor: 'var(--gp-border)', color: 'var(--gp-text-muted)' }}
              >
                还没有配置
                <br />
                添加一个模型开始使用
              </div>
            ) : (
              profiles.map((profile) => {
                const isSelected = selected?.id === profile.id;
                const inUse = config?.activeProfileId === profile.id;
                return (
                  <button
                    key={profile.id}
                    type="button"
                    className="flex w-full items-center gap-2.5 rounded-lg border px-4 py-3 text-left transition-colors"
                    style={{
                      borderColor: isSelected ? 'var(--gp-accent)' : 'var(--gp-border)',
                      background: isSelected ? 'var(--gp-accent-soft)' : 'var(--gp-bg)',
                    }}
                    onClick={() => setSelectedId(profile.id)}
                  >
                    <span
                      className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md"
                      style={{
                        background: inUse ? 'var(--gp-accent)' : 'var(--gp-bg-sunken)',
                        color: inUse ? '#fff' : 'var(--gp-text-muted)',
                      }}
                    >
                      <Cpu size={14} />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span
                        className="flex items-center gap-1.5"
                        style={{ opacity: profile.enabled ? 1 : 0.5 }}
                      >
                        <span
                          className="min-w-0 truncate text-sm font-medium"
                          style={{ color: isSelected ? 'var(--gp-accent)' : 'var(--gp-text)' }}
                        >
                          {profile.name}
                        </span>
                        {inUse && (
                          <span
                            className="shrink-0 rounded px-1.5 py-0.5 text-[10px]"
                            style={{ background: 'var(--gp-accent)', color: '#fff' }}
                          >
                            当前
                          </span>
                        )}
                      </span>
                      <span
                        className="mt-1 block truncate text-xs"
                        style={{ color: 'var(--gp-text-muted)' }}
                      >
                        {profile.models.length > 0
                          ? `${profile.models.length} 个模型`
                          : '未选择模型'}
                        {!profile.enabled && ' · 已停用'}
                      </span>
                    </span>
                  </button>
                );
              })
            )}
          </div>

          <button
            type="button"
            className="mt-2 flex items-center justify-center gap-1.5 rounded-lg border border-dashed px-2 py-2.5 text-[13px] transition-colors"
            style={{ borderColor: 'var(--gp-border)', color: 'var(--gp-text-muted)' }}
            onClick={() => void addProfile()}
          >
            <Plus size={13} />
            添加模型
          </button>
        </div>

        {/* Detail panel */}
        <div className="min-w-0 flex-1">
          {selected ? (
            <AiProfileEditor
              key={selected.id}
              profile={selected}
              formats={formats}
              isActive={config?.activeProfileId === selected.id}
              activeModel={config?.activeModel ?? null}
              onSave={saveProfile}
              onDelete={deleteProfile}
              onSetActive={setActive}
              onDeleted={() => setSelectedId(null)}
            />
          ) : (
            <div
              className="flex h-full flex-col items-center justify-center gap-2 rounded-lg border border-dashed text-[13px]"
              style={{ borderColor: 'var(--gp-border)', color: 'var(--gp-text-muted)' }}
            >
              <Cpu size={20} strokeWidth={1.2} />
              选择左侧配置，或添加一个新模型
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

interface AiProfileEditorProps {
  profile: AiProfileView;
  formats: AiFormatInfo[];
  isActive: boolean;
  activeModel: string | null;
  onSave: (profile: AiProfile) => Promise<boolean>;
  onDelete: (profileId: string) => Promise<void>;
  onSetActive: (profileId: string, model?: string | null) => Promise<void>;
  onDeleted: () => void;
}

function AiProfileEditor({
  profile,
  formats,
  isActive,
  activeModel,
  onSave,
  onDelete,
  onSetActive,
  onDeleted,
}: AiProfileEditorProps) {
  const pushToast = useAppStore((s) => s.pushToast);
  const setKey = useAiStore((s) => s.setKey);
  const clearKey = useAiStore((s) => s.clearKey);
  const listModels = useAiStore((s) => s.listModels);
  const testProfile = useAiStore((s) => s.testProfile);

  const [name, setName] = useState(profile.name);
  const [format, setFormat] = useState(profile.format);
  const [baseUrl, setBaseUrl] = useState(profile.baseUrl);
  const [models, setModels] = useState<string[]>(profile.models);
  const [enabled, setEnabled] = useState(profile.enabled);
  const [keyInput, setKeyInput] = useState('');
  const [manualModel, setManualModel] = useState('');
  /** Raw list returned by the provider; nothing here is usable until picked. */
  const [candidates, setCandidates] = useState<string[]>([]);
  const [fetching, setFetching] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; text: string } | null>(null);

  const formatInfo = formats.find((f) => f.id === format) ?? null;
  const requiresKey = formatInfo?.requiresKey ?? format !== 'ollama';

  // Fetched models and already-selected ones share one list so a model that was
  // added manually still shows up next to the provider's catalogue.
  const options = Array.from(new Set([...candidates, ...models]));

  const toggleModel = (model: string) => {
    setModels((current) =>
      current.includes(model) ? current.filter((m) => m !== model) : [...current, model],
    );
  };

  const dirty =
    name !== profile.name ||
    format !== profile.format ||
    baseUrl !== profile.baseUrl ||
    enabled !== profile.enabled ||
    models.join('\n') !== profile.models.join('\n');

  const save = async () => {
    const ok = await onSave({
      id: profile.id,
      name,
      format,
      baseUrl,
      models,
      enabled,
    });
    if (ok) {
      pushToast({ kind: 'success', message: '模型配置已保存' });
    } else {
      pushToast({ kind: 'error', message: '保存失败，请检查名称和 API 地址' });
    }
  };

  const saveKey = async () => {
    if (!keyInput.trim()) return;
    const ok = await setKey(profile.id, keyInput.trim());
    if (ok) {
      setKeyInput('');
      setTestResult(null);
      pushToast({ kind: 'success', message: 'API Key 已保存到系统凭据管理器' });
    } else {
      pushToast({ kind: 'error', message: '保存 API Key 失败' });
    }
  };

  /**
   * Persists anything the request depends on before it runs.
   *
   * Both the profile and the key live on the backend, so a request issued while
   * the form still holds unsaved edits would use stale values — most visibly a
   * missing key, which surfaces as a confusing 401.
   */
  const flushPendingEdits = async (): Promise<boolean> => {
    if (dirty) {
      const ok = await onSave({ id: profile.id, name, format, baseUrl, models, enabled });
      if (!ok) return false;
    }
    if (keyInput.trim()) {
      const ok = await setKey(profile.id, keyInput.trim());
      if (!ok) return false;
      setKeyInput('');
    }
    return true;
  };

  const fetchModels = async () => {
    setFetching(true);
    try {
      if (!(await flushPendingEdits())) {
        pushToast({ kind: 'error', message: '请先修正配置再获取模型' });
        return;
      }
      const list = await listModels(profile.id);
      if (list.length === 0) {
        pushToast({ kind: 'info', message: '该服务未返回任何模型' });
        return;
      }
      // Fetched models are candidates only: the user picks which ones to keep,
      // so a provider exposing hundreds of ids does not flood the switcher.
      setCandidates(list);
      pushToast({
        kind: 'success',
        message: `获取到 ${list.length} 个模型，请勾选要使用的`,
      });
    } catch (error) {
      pushToast({ kind: 'error', message: `获取模型失败：${(error as Error).message}` });
    } finally {
      setFetching(false);
    }
  };

  const runTest = async () => {
    setTesting(true);
    setTestResult(null);
    try {
      if (!(await flushPendingEdits())) {
        setTestResult({ ok: false, text: '请先修正配置再测试' });
        return;
      }
      const reply = await testProfile(profile.id);
      setTestResult({ ok: true, text: reply || 'OK' });
    } catch (error) {
      setTestResult({ ok: false, text: (error as Error).message });
    } finally {
      setTesting(false);
    }
  };

  const addManualModel = () => {
    const value = manualModel.trim();
    if (!value) return;
    if (models.includes(value)) {
      pushToast({ kind: 'info', message: '该模型已在已选列表中' });
      return;
    }
    // A manually typed id is an explicit choice, so it is selected right away
    // instead of landing in the candidate list unselected.
    setCandidates((current) => (current.includes(value) ? current : [...current, value]));
    setModels([...models, value]);
    setManualModel('');
  };

  return (
    <div
      className="flex h-full flex-col overflow-hidden rounded-lg border"
      style={{ borderColor: 'var(--gp-border)', background: 'var(--gp-bg)' }}
    >
      <div
        className="flex shrink-0 items-center justify-between border-b px-4 py-3"
        style={{ borderColor: 'var(--gp-border)', background: 'var(--gp-bg-muted)' }}
      >
        <div className="flex min-w-0 items-center gap-2">
          <span className="truncate text-sm font-semibold" style={{ color: 'var(--gp-text)' }}>
            {name || '未命名'}
          </span>
          {isActive ? (
            <span
              className="shrink-0 rounded px-1.5 py-0.5 text-xs"
              style={{ background: 'var(--gp-accent)', color: '#fff' }}
            >
              使用中
            </span>
          ) : (
            <button
              type="button"
              className="shrink-0 rounded border px-2 py-0.5 text-xs"
              style={{ borderColor: 'var(--gp-border)', color: 'var(--gp-text)' }}
              onClick={() => void onSetActive(profile.id)}
            >
              设为当前
            </button>
          )}
        </div>
        <button
          type="button"
          className="shrink-0 rounded p-1"
          style={{ color: 'var(--gp-text-muted)' }}
          title="删除该模型配置"
          onClick={() => {
            void onDelete(profile.id).then(onDeleted);
          }}
        >
          <Trash size={12} />
        </button>
      </div>

      <div className="min-h-0 flex-1 space-y-3 overflow-auto px-4 py-3.5">
        {/* Connection */}
        <div className="space-y-2">
          <SectionLabel>连接</SectionLabel>

          <Field label="显示名称">
            <input
              className="w-full rounded border px-2.5 py-2 text-sm outline-none"
              style={inputStyle}
              value={name}
              onChange={(event) => setName(event.target.value)}
            />
          </Field>

          <Field label="API 格式">
            <select
              className="w-full rounded border px-2.5 py-2 text-sm outline-none"
              style={inputStyle}
              value={format}
              onChange={(event) => {
                const next = event.target.value;
                setFormat(next);
                // Switching format changes the expected URL shape; adopt the
                // default so the user does not have to remember it.
                const info = formats.find((f) => f.id === next);
                if (info) setBaseUrl(info.defaultBaseUrl);
              }}
            >
              {formats.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.label}
                </option>
              ))}
            </select>
          </Field>

          <Field label="API 地址">
            <input
              className="w-full rounded border px-2.5 py-2 text-sm outline-none"
              style={inputStyle}
              placeholder={formatInfo?.defaultBaseUrl ?? 'https://api.openai.com/v1'}
              value={baseUrl}
              onChange={(event) => setBaseUrl(event.target.value)}
            />
            <div className="mt-1 text-xs" style={{ color: 'var(--gp-text-muted)' }}>
              需与所选格式一致，OpenAI 兼容地址通常以 /v1 结尾
            </div>
          </Field>

          {requiresKey && (
            <Field label="API Key">
              {profile.hasKey ? (
                <div className="flex items-center justify-between rounded border px-2 py-1.5"
                  style={{ borderColor: 'var(--gp-border)', background: 'var(--gp-bg-muted)' }}
                >
                  <span className="text-[13px]" style={{ color: 'var(--gp-text)' }}>
                    {profile.keyHint}
                  </span>
                  <button
                    type="button"
                    className="rounded px-1.5 py-0.5 text-xs"
                    style={{ color: 'var(--gp-text-muted)' }}
                    onClick={() => {
                      setTestResult(null);
                      void clearKey(profile.id);
                    }}
                  >
                    清除
                  </button>
                </div>
              ) : (
                <div className="flex gap-1.5">
                  <input
                    type="password"
                    className="min-w-0 flex-1 rounded border px-2.5 py-2 text-sm outline-none"
                    style={inputStyle}
                    placeholder="粘贴 API Key"
                    value={keyInput}
                    onChange={(event) => setKeyInput(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') void saveKey();
                    }}
                  />
                  <button
                    type="button"
                    className="rounded px-2.5 py-1.5 text-[13px] text-white disabled:opacity-40"
                    style={{ background: 'var(--gp-accent)' }}
                    disabled={!keyInput.trim()}
                    onClick={() => void saveKey()}
                  >
                    保存
                  </button>
                </div>
              )}
            </Field>
          )}
        </div>

        <div className="h-px" style={{ background: 'var(--gp-border)' }} />

        {/* Models */}
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <SectionLabel>
              模型
              {models.length > 0 && (
                <span style={{ color: 'var(--gp-accent)' }}> · 已选 {models.length}</span>
              )}
            </SectionLabel>
            <button
              type="button"
              className="flex items-center gap-1 rounded border px-2.5 py-1.5 text-xs disabled:opacity-40"
              style={{ borderColor: 'var(--gp-border)', color: 'var(--gp-text)' }}
              disabled={fetching}
              onClick={() => void fetchModels()}
            >
              {fetching ? (
                <Loader2 size={10} className="animate-spin" />
              ) : (
                <RefreshCw size={10} />
              )}
              {fetching ? '获取中' : '获取列表'}
            </button>
          </div>

          {options.length > 0 ? (
            <>
              <div
                className="max-h-44 overflow-auto rounded border"
                style={{ borderColor: 'var(--gp-border)' }}
              >
                {options.map((model) => {
                  const picked = models.includes(model);
                  const inUse = isActive && activeModel === model;
                  return (
                    <div
                      key={model}
                      className="flex items-center gap-2 border-b px-2.5 py-2 last:border-b-0"
                      style={{
                        borderColor: 'var(--gp-border)',
                        background: picked ? 'var(--gp-accent-soft)' : 'transparent',
                      }}
                    >
                      <button
                        type="button"
                        className="flex min-w-0 flex-1 items-center gap-2 text-left"
                        title={picked ? '取消选择' : '选择该模型'}
                        onClick={() => toggleModel(model)}
                      >
                        <span
                          className="flex h-4 w-4 shrink-0 items-center justify-center rounded border"
                          style={{
                            borderColor: picked ? 'var(--gp-accent)' : 'var(--gp-border)',
                            background: picked ? 'var(--gp-accent)' : 'transparent',
                          }}
                        >
                          {picked && <Check size={10} style={{ color: '#fff' }} />}
                        </span>
                        <span
                          className="min-w-0 truncate text-[13px]"
                          style={{
                            color: inUse ? 'var(--gp-accent)' : 'var(--gp-text)',
                            opacity: picked ? 1 : 0.55,
                          }}
                        >
                          {model}
                        </span>
                      </button>
                      {inUse ? (
                        <span
                          className="shrink-0 rounded px-1.5 py-0.5 text-[10px]"
                          style={{ background: 'var(--gp-accent)', color: '#fff' }}
                        >
                          当前
                        </span>
                      ) : (
                        picked && (
                          <button
                            type="button"
                            className="shrink-0 rounded px-1.5 py-0.5 text-[10px]"
                            style={{ color: 'var(--gp-text-muted)' }}
                            title="设为当前模型"
                            onClick={() => void onSetActive(profile.id, model)}
                          >
                            设为当前
                          </button>
                        )
                      )}
                    </div>
                  );
                })}
              </div>
              <div className="text-xs" style={{ color: 'var(--gp-text-muted)' }}>
                勾选要启用的模型，只有勾选的模型会出现在切换列表中
              </div>
            </>
          ) : (
            <div
              className="rounded border border-dashed px-3 py-5 text-center text-xs leading-relaxed"
              style={{ borderColor: 'var(--gp-border)', color: 'var(--gp-text-muted)' }}
            >
              还没有模型
              <br />
              点击「获取列表」从服务拉取，或在下方手动添加
            </div>
          )}

          <div className="flex gap-1.5">
            <input
              className="min-w-0 flex-1 rounded border px-2.5 py-1.5 text-[13px] outline-none"
              style={inputStyle}
              placeholder="手动添加模型 ID"
              value={manualModel}
              onChange={(event) => setManualModel(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') addManualModel();
              }}
            />
            <button
              type="button"
              className="rounded border px-2.5 py-1.5 text-xs disabled:opacity-40"
              style={{ borderColor: 'var(--gp-border)', color: 'var(--gp-text)' }}
              disabled={!manualModel.trim()}
              onClick={addManualModel}
            >
              添加
            </button>
          </div>
        </div>

        <div className="h-px" style={{ background: 'var(--gp-border)' }} />

        {/* Status */}
        <div className="space-y-2">
          <SectionLabel>状态</SectionLabel>
          <div className="flex items-center gap-2">
            <button
              type="button"
              className="rounded border px-2.5 py-1.5 text-xs"
              style={{
                borderColor: enabled ? 'var(--gp-accent)' : 'var(--gp-border)',
                background: enabled ? 'var(--gp-accent-soft)' : 'transparent',
                color: enabled ? 'var(--gp-accent)' : 'var(--gp-text)',
              }}
              onClick={() => setEnabled(!enabled)}
            >
              {enabled ? '已启用' : '已停用'}
            </button>
            <button
              type="button"
              className="flex items-center gap-1 rounded border px-2.5 py-1.5 text-xs disabled:opacity-40"
              style={{ borderColor: 'var(--gp-border)', color: 'var(--gp-text)' }}
              disabled={testing}
              onClick={() => void runTest()}
            >
              {testing ? <Loader2 size={10} className="animate-spin" /> : <Sparkles size={10} />}
              {testing ? '测试中' : '测试连接'}
            </button>
          </div>

          {testResult && (
            <div
              className="flex items-start gap-1.5 rounded border px-2.5 py-2 text-xs"
              style={{
                borderColor: testResult.ok ? 'var(--gp-success)' : 'var(--gp-danger)',
                color: testResult.ok ? 'var(--gp-success)' : 'var(--gp-danger)',
              }}
            >
              {testResult.ok ? <CheckCircle2 size={12} /> : <AlertCircle size={12} />}
              <span className="min-w-0 break-words">
                {testResult.ok ? `连接正常：${testResult.text}` : testResult.text}
              </span>
            </div>
          )}
        </div>
      </div>

      <div
        className="flex shrink-0 items-center justify-between gap-2 border-t px-4 py-3"
        style={{ borderColor: 'var(--gp-border)', background: 'var(--gp-bg-muted)' }}
      >
        <span className="text-xs" style={{ color: 'var(--gp-text-muted)' }}>
          {dirty ? '有未保存的修改' : '已保存'}
        </span>
        <button
          type="button"
          className="rounded px-3.5 py-1.5 text-[13px] text-white disabled:opacity-40"
          style={{ background: 'var(--gp-accent)' }}
          disabled={!dirty}
          onClick={() => void save()}
        >
          保存配置
        </button>
      </div>
    </div>
  );
}

function SectionLabel({ children }: { children: React.ReactNode }) {
  return (
    <div
      className="text-xs font-semibold uppercase tracking-wide"
      style={{ color: 'var(--gp-text-muted)' }}
    >
      {children}
    </div>
  );
}

const inputStyle: React.CSSProperties = {
  background: 'var(--gp-bg)',
  borderColor: 'var(--gp-border)',
  color: 'var(--gp-text)',
};

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <div className="mb-1 text-[13px]" style={{ color: 'var(--gp-text-muted)' }}>
        {label}
      </div>
      {children}
    </div>
  );
}

function AboutSection({
  version,
  user,
  workspace,
}: {
  version: string;
  user: string | null;
  workspace: string | null;
}) {
  const pushToast = useAppStore((s) => s.pushToast);
  const [dataDir, setDataDir] = useState<string | null>(null);

  const revealDataDir = async () => {
    try {
      const dir = await api.appDataDir();
      setDataDir(dir);
      await api.revealInExplorer();
    } catch (error) {
      pushToast({ kind: 'error', message: (error as Error).message });
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex items-center gap-3">
        <div
          className="flex h-12 w-12 items-center justify-center rounded-xl text-lg font-bold text-white"
          style={{ background: 'linear-gradient(135deg, #2563eb, #7c3aed)' }}
        >
          GP
        </div>
        <div>
          <div className="text-base font-semibold" style={{ color: 'var(--gp-text)' }}>
            GitPaper
          </div>
          <div className="text-[13px]" style={{ color: 'var(--gp-text-muted)' }}>
            版本 {version} · Write like Feishu. Store like GitHub.
          </div>
        </div>
      </div>

      <Group title="运行状态">
        <Row label="当前账号">
          {user ? (
            <span className="flex items-center gap-1 text-sm" style={{ color: 'var(--gp-success)' }}>
              <CheckCircle2 size={12} />
              {user}
            </span>
          ) : (
            <span className="flex items-center gap-1 text-sm" style={{ color: 'var(--gp-text-muted)' }}>
              <AlertCircle size={12} />
              未连接
            </span>
          )}
        </Row>
        <Row label="当前仓库">
          <span
            className="max-w-[280px] truncate text-sm"
            style={{ color: 'var(--gp-text-muted)' }}
            title={workspace ?? undefined}
          >
            {workspace ?? '未打开'}
          </span>
        </Row>
        <Row label="应用数据目录" description="配置、缓存与日志的存放位置">
          <button
            className="rounded border px-2.5 py-1.5 text-[13px]"
            style={{ borderColor: 'var(--gp-border)', color: 'var(--gp-text)' }}
            onClick={() => void revealDataDir()}
          >
            打开
          </button>
        </Row>
        {dataDir && (
          <div
            className="break-all px-3 py-2 font-mono text-xs"
            style={{ color: 'var(--gp-text-muted)' }}
          >
            {dataDir}
          </div>
        )}
      </Group>

      <Group title="链接">
        <Row label="项目主页" description="在浏览器中打开 GitHub 仓库">
          <button
            className="flex items-center gap-1 rounded border px-2.5 py-1.5 text-[13px]"
            style={{ borderColor: 'var(--gp-border)', color: 'var(--gp-text)' }}
            onClick={() =>
              void api
                .openInBrowser('https://github.com/Yt-nn/GitPaper')
                .catch((error: Error) =>
                  pushToast({ kind: 'error', message: error.message }),
                )
            }
          >
            <Globe size={11} />
            github.com/Yt-nn/GitPaper
            <ExternalLink size={10} />
          </button>
        </Row>
      </Group>

      <div className="text-[13px] leading-relaxed" style={{ color: 'var(--gp-text-muted)' }}>
        GitPaper 是一个面向 GitHub 用户的轻量 Markdown 桌面编辑器。
        文件以纯 Markdown 保存在本地仓库，通过 Git 同步，不依赖任何私有云服务。
      </div>
    </div>
  );
}
