import { Index, Show, batch, createEffect, createSignal, onMount, untrack } from 'solid-js';
import { Icon } from '../components/icons.tsx';
import { type ChatModel, type ChatSettings, newModel, readCatalog } from './settings.ts';

export function CatalogSettings(props: {
  value: ChatSettings;
  hasHistory: boolean;
  disabled: boolean;
  onChange: (value: ChatSettings) => void;
  onApply: (event: SubmitEvent) => void;
}) {
  const [catalogText, setCatalogText] = createSignal(JSON.stringify(props.value.models, null, 2));
  const [error, setError] = createSignal('');
  let endpoint!: HTMLInputElement;
  let modelId!: HTMLInputElement;
  onMount(() => endpoint.focus({ preventScroll: true }));
  // Catalog parsed from the textarea: its exact text stays; other sources re-serialize.
  let typed: readonly ChatModel[] | undefined;
  createEffect(() => {
    const models = props.value.models;
    if (models !== typed && !untrack(error)) setCatalogText(JSON.stringify(models, null, 2));
  });
  // Keep editing the same row even if its unfinished ID matches another model.
  const locate = (models: readonly ChatModel[]) =>
    Math.max(
      0,
      models.findIndex((model) => model.id === props.value.model),
    );
  const [row, setRow] = createSignal(untrack(() => locate(props.value.models)));
  const selected = () => props.value.models[row()]!;
  function select(models: readonly ChatModel[], index: number) {
    batch(() => {
      setRow(index);
      props.onChange({ ...props.value, models, model: models[index]!.id });
    });
  }
  function changeModel<K extends keyof ChatModel>(field: K, value: ChatModel[K]) {
    const current = selected();
    const next = { ...current, [field]: value };
    if (field === 'id' && (!current.name || current.name === current.id)) next.name = String(value);
    const models = props.value.models.slice();
    models[row()] = next;
    select(models, row());
  }
  function editJson(text: string) {
    setCatalogText(text);
    try {
      const models = readCatalog(JSON.parse(text));
      typed = models;
      setError('');
      select(models, locate(models));
    } catch (error) {
      setError(error instanceof Error ? error.message : String(error));
    }
  }
  const complete = () => !!selected().baseUrl.trim() && !!selected().id.trim() && !error();

  function addModel() {
    let index = props.value.models.length + 1;
    while (
      props.value.models.some(
        (model) => model.id === `model-${index}` || model.provider === `model-${index}`,
      )
    )
      index++;
    const model = newModel(`model-${index}`, selected().baseUrl);
    setError('');
    select([...props.value.models, model], props.value.models.length);
    modelId.focus();
    modelId.select();
  }
  return (
    <form
      class="rf-ai__settings"
      onSubmit={(event) => {
        if (error()) event.preventDefault();
        else props.onApply(event);
      }}
    >
      <fieldset disabled={props.disabled}>
        <div>
          <h3>Connection</h3>
          <Show
            when={props.value.models.length > 1}
            fallback={
              <p class="rf-ai__instructions">
                Use an OpenAI-compatible provider URL or proxy path.
              </p>
            }
          >
            <select
              aria-label="Edit model"
              onChange={(event) => select(props.value.models, event.currentTarget.selectedIndex)}
            >
              <Index each={props.value.models}>
                {(model, index) => (
                  <option value={model().id} selected={index === row()}>
                    {model().name || model().id || 'New model'}
                  </option>
                )}
              </Index>
            </select>
          </Show>
        </div>
        <label>
          <span class="rf-ai__field-heading">
            Base URL <small>Required</small>
          </span>
          <input
            ref={endpoint}
            aria-label="Base URL"
            value={selected().baseUrl}
            onInput={(event) => changeModel('baseUrl', event.currentTarget.value)}
            placeholder="e.g. /ai-proxy/v1"
            required
          />
        </label>
        <label>
          <span class="rf-ai__field-heading">
            Model <small>Required</small>
          </span>
          <input
            ref={modelId}
            aria-label="Model"
            value={selected().id}
            placeholder="Enter model ID"
            onInput={(event) => changeModel('id', event.currentTarget.value)}
            required
          />
        </label>
        <label>
          <span class="rf-ai__field-heading">
            API key <small>Optional</small>
          </span>
          <input
            aria-label="API key (optional)"
            type="password"
            placeholder="Enter a key for this chat"
            autocomplete="off"
            value={props.value.apiKeys[selected().provider] ?? ''}
            onInput={(event) =>
              props.onChange({
                ...props.value,
                apiKeys: {
                  ...props.value.apiKeys,
                  [selected().provider]: event.currentTarget.value,
                },
              })
            }
          />
        </label>
        <details>
          <summary>
            <Icon name="chevron-right" size={15} />
            Keys and storage
          </summary>
          <p>
            The catalog and selection are saved in this browser. Keys, headers and run limits stay
            in this chat.
          </p>
          <p>
            The key belongs to “{selected().provider}”. Adding a model creates a separate provider.
          </p>
          <p>
            Provider errors mask keys and header values for names containing auth, key, token,
            secret, cookie or session. This includes Idempotency-Key. The filter skips header values
            under 8 characters.
          </p>
        </details>
        <section class="rf-ai__more-models" aria-labelledby="rf-catalog-heading">
          <div>
            <h3 id="rf-catalog-heading">Model catalog</h3>
            <button
              type="button"
              class="rf-btn rf-ai__add"
              aria-describedby={complete() ? 'rf-add-hint' : 'rf-apply-hint rf-add-hint'}
              disabled={!complete()}
              onClick={addModel}
            >
              <Icon name="plus" size={15} /> Add model
            </button>
          </div>
          <p id="rf-add-hint">
            {error()
              ? 'Fix the catalog error to add a model.'
              : complete()
                ? 'Add creates a draft. Apply saves all models.'
                : 'Complete the connection to add another.'}
          </p>
          <details>
            <summary>
              <Icon name="chevron-right" size={15} />
              Advanced catalog
            </summary>
            <label>
              Model catalog (JSON)
              <textarea
                rows={10}
                value={catalogText()}
                onInput={(event) => editJson(event.currentTarget.value)}
                spellcheck={false}
              />
            </label>
            <p>
              Set request defaults with thinking, temperature and samplingParams. This form uses the
              OpenAI-compatible protocol.
            </p>
          </details>
          <Show when={error()}>
            <p role="alert">{error()}</p>
          </Show>
        </section>
        <h3 class="rf-ai__limits-heading">Run limits</h3>
        <div class="rf-ai__limits">
          <label>
            Tool limit
            <input
              type="number"
              min="1"
              step="1"
              value={props.value.maxToolCalls}
              onInput={(event) =>
                props.onChange({ ...props.value, maxToolCalls: Number(event.currentTarget.value) })
              }
              required
            />
          </label>
          <label>
            Time limit (s)
            <input
              type="number"
              aria-label="Time limit (seconds)"
              min="1"
              step="1"
              value={props.value.runTimeoutMs / 1000}
              onInput={(event) =>
                props.onChange({
                  ...props.value,
                  runTimeoutMs: Number(event.currentTarget.value) * 1000,
                })
              }
              required
            />
          </label>
        </div>
      </fieldset>
      <div class="rf-ai__apply">
        <button
          type="submit"
          class="rf-btn rf-btn--lime"
          disabled={props.disabled || !complete()}
          aria-label="Apply and reset chat"
          aria-describedby="rf-apply-hint"
          title={
            !complete()
              ? error() || 'Enter the base URL and model ID to apply'
              : props.hasHistory
                ? undefined
                : 'Starts a new conversation. Your draft and attachments are kept.'
          }
        >
          {props.hasHistory ? 'Apply and reset chat' : 'Apply'}
        </button>
        <span
          id="rf-apply-hint"
          class="rf-ai__apply-hint"
          title={complete() ? selected().id : undefined}
        >
          {error()
            ? 'Fix the catalog error to apply.'
            : !complete()
              ? 'Enter a base URL and model ID to apply.'
              : `Starts a new chat with ${selected().id}.`}
        </span>
      </div>
    </form>
  );
}
