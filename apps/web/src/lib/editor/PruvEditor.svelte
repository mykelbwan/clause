<script lang="ts">
  import { autocompletion, type CompletionContext, type CompletionResult } from '@codemirror/autocomplete';
  import { defaultKeymap, history, historyKeymap } from '@codemirror/commands';
  import { lintGutter, linter, setDiagnostics, type Diagnostic } from '@codemirror/lint';
  import { Compartment, EditorState, RangeSetBuilder, StateEffect, StateField, Transaction } from '@codemirror/state';
  import {
    Decoration,
    EditorView,
    WidgetType,
    highlightActiveLine,
    highlightActiveLineGutter,
    hoverTooltip,
    keymap,
    lineNumbers,
    type DecorationSet
  } from '@codemirror/view';
  import { onDestroy, onMount } from 'svelte';
  import { compileContract, type ApiDiagnostic } from '$lib/api';
  import {
    computeInlayHints,
    getHoverInfo,
    getPruvCompletions,
    mapApiDiagnosticsToLint,
    runStaticChecks,
    type InlayHint
  } from './pruvIntelligence';
  import { clauseHighlightStyle, pruvStreamLanguage } from './pruvLanguage';

  interface Props {
    value: string;
    fileKey?: string;
    focusRequest?: { seq: number; cursorOffset?: number } | null;
    params?: Record<string, string | boolean>;
    diagnostics?: ApiDiagnostic[];
    lineToSlots?: Record<number, number[]>;
    referenceSource?: string;
    highlightedLines?: number[];
    errorLines?: number[];
    showInlayHints?: boolean;
    liveLintEnabled?: boolean;
    onchange?: (next: string) => void;
    onhoverline?: (line: number | null) => void;
    onlivediagnostics?: (diags: ApiDiagnostic[]) => void;
  }

  let {
    value = $bindable(''),
    fileKey = '',
    focusRequest = null,
    params = {},
    diagnostics = [],
    lineToSlots = {},
    referenceSource,
    highlightedLines = [],
    errorLines = [],
    showInlayHints = true,
    liveLintEnabled = true,
    onchange,
    onhoverline,
    onlivediagnostics
  }: Props = $props();

  let containerEl: HTMLDivElement | null = null;
  let view: EditorView | null = null;
  let ignoreExternalUpdate = false;
  let lastFileKey = '';
  let lastFocusSeq = 0;
  let lastParamsKey = '';
  let lintSeq = 0;
  let lastCommittedDiagnostics: Diagnostic[] = [];
  let latestParams: Record<string, string | boolean> = {};
  let latestDiagnostics: ApiDiagnostic[] = [];
  let latestLiveLint = true;
  let latestLineToSlots: Record<number, number[]> = {};
  let latestReferenceSource: string | undefined = undefined;
  let latestShowInlayHints = true;

  function serializeParams(p: Record<string, string | boolean>): string {
    return JSON.stringify(
      Object.keys(p)
        .sort()
        .map((k) => [k, p[k]])
    );
  }

  class InlayBadgeWidget extends WidgetType {
    readonly text: string;
    readonly kind: 'type' | 'op';

    constructor(text: string, kind: 'type' | 'op') {
      super();
      this.text = text;
      this.kind = kind;
    }

    eq(other: InlayBadgeWidget): boolean {
      return other.text === this.text && other.kind === this.kind;
    }

    toDOM(): HTMLElement {
      const span = document.createElement('span');
      span.className = `cm-inlay-badge cm-inlay-${this.kind}`;
      span.textContent = this.text;
      return span;
    }

    ignoreEvent(): boolean {
      return true;
    }
  }

  const setHighlights = StateEffect.define<{ linked: number[]; errors: number[] }>();
  const setInlayHints = StateEffect.define<InlayHint[]>();
  const triggerRelint = StateEffect.define<void>();

  const lineHighlightField = StateField.define<DecorationSet>({
    create() {
      return Decoration.none;
    },
    update(deco, tr) {
      for (const e of tr.effects) {
        if (e.is(setHighlights)) {
          const builder = new RangeSetBuilder<Decoration>();
          const linkedSet = new Set(e.value.linked);
          const errorSet = new Set(e.value.errors);
          const doc = tr.state.doc;
          for (let lineNo = 1; lineNo <= doc.lines; lineNo++) {
            const isLinked = linkedSet.has(lineNo);
            const isError = errorSet.has(lineNo);
            if (!isLinked && !isError) continue;
            const classes = [isLinked ? 'linked-active' : '', isError ? 'diagnostic-error' : '']
              .filter(Boolean)
              .join(' ');
            const line = doc.line(lineNo);
            builder.add(line.from, line.from, Decoration.line({ class: classes }));
          }
          return builder.finish();
        }
      }
      return deco.map(tr.changes);
    },
    provide: (f) => EditorView.decorations.from(f)
  });

  const inlayHintsField = StateField.define<DecorationSet>({
    create() {
      return Decoration.none;
    },
    update(deco, tr) {
      for (const e of tr.effects) {
        if (e.is(setInlayHints)) {
          const builder = new RangeSetBuilder<Decoration>();
          const doc = tr.state.doc;
          const byLine = new Map<number, InlayHint[]>();
          for (const hint of e.value) {
            if (hint.line < 1 || hint.line > doc.lines) continue;
            const list = byLine.get(hint.line) ?? [];
            list.push(hint);
            byLine.set(hint.line, list);
          }
          const sortedLines = Array.from(byLine.keys()).sort((a, b) => a - b);
          for (const lineNo of sortedLines) {
            const line = doc.line(lineNo);
            const hints = byLine.get(lineNo) ?? [];
            for (const hint of hints) {
              builder.add(
                line.to,
                line.to,
                Decoration.widget({
                  widget: new InlayBadgeWidget(hint.text, hint.kind),
                  side: 1
                })
              );
            }
          }
          return builder.finish();
        }
      }
      return deco.map(tr.changes);
    },
    provide: (f) => EditorView.decorations.from(f)
  });

  function pruvCompletionSource(context: CompletionContext): CompletionResult | null {
    const word = context.matchBefore(/[a-zA-Z_][a-zA-Z0-9_]*/);
    if (!word && !context.explicit) return null;
    const from = word ? word.from : context.pos;
    const options = getPruvCompletions(context.state.doc.toString(), context.pos).map((entry) => ({
      label: entry.label,
      type: entry.type,
      detail: entry.detail,
      info: entry.info,
      boost: entry.boost
    }));
    return {
      from,
      options,
      validFor: /^[a-zA-Z_][a-zA-Z0-9_]*$/
    };
  }

  const pruvHover = hoverTooltip((editorView, pos) => {
    const line = editorView.state.doc.lineAt(pos);
    const col = pos - line.from;
    const text = line.text;
    let start = col;
    let end = col;
    while (start > 0 && /[a-zA-Z0-9_]/.test(text[start - 1] ?? '')) start--;
    while (end < text.length && /[a-zA-Z0-9_]/.test(text[end] ?? '')) end++;
    if (start === end) return null;
    const word = text.slice(start, end);
    const info = getHoverInfo(word, editorView.state.doc.toString());
    if (!info) return null;

    return {
      pos: line.from + start,
      end: line.from + end,
      above: true,
      create() {
        const dom = document.createElement('div');
        dom.className = 'cm-clause-tooltip';

        const header = document.createElement('div');
        header.className = 'cm-clause-tooltip-head';

        const title = document.createElement('span');
        title.className = 'cm-clause-tooltip-title';
        title.textContent = info.title;
        header.appendChild(title);

        const typeBadge = document.createElement('span');
        typeBadge.className = 'cm-clause-tooltip-type';
        typeBadge.textContent = info.type;
        header.appendChild(typeBadge);

        dom.appendChild(header);

        const mut = document.createElement('div');
        mut.className = 'cm-clause-tooltip-mut';
        mut.textContent = info.mutability;
        dom.appendChild(mut);

        const desc = document.createElement('div');
        desc.className = 'cm-clause-tooltip-desc';
        desc.textContent = info.description;
        dom.appendChild(desc);

        if (info.warning) {
          const warn = document.createElement('div');
          warn.className = 'cm-clause-tooltip-warn';
          warn.textContent = info.warning;
          dom.appendChild(warn);
        }

        return { dom };
      }
    };
  });

  const pruvLiveLinter = linter(
    async (editorView): Promise<Diagnostic[]> => {
      const reqSeq = ++lintSeq;
      const docText = editorView.state.doc.toString();
      const currentParams = latestParams;
      const staticDiags = runStaticChecks(docText, currentParams).map((d) => ({
        from: d.from,
        to: d.to,
        severity: d.severity,
        message: d.message,
        source: d.source
      }));

      let apiDiags: Diagnostic[] = [];
      if (latestLiveLint && docText.trim().length > 0) {
        try {
          const res = await compileContract(docText, currentParams);
          if (reqSeq !== lintSeq) return lastCommittedDiagnostics;
          if (!res.ok) {
            const rawDiags =
              res.diagnostics && res.diagnostics.length > 0
                ? res.diagnostics
                : [{ line: null, column: null, message: res.error }];
            apiDiags = mapApiDiagnosticsToLint(docText, rawDiags).map((d) => ({
              from: d.from,
              to: d.to,
              severity: d.severity,
              message: d.message,
              source: d.source
            }));
            onlivediagnostics?.(rawDiags);
          } else {
            onlivediagnostics?.([]);
          }
        } catch {
          if (reqSeq !== lintSeq) return lastCommittedDiagnostics;
          // Offline mode: fall back to any parent-provided diagnostics + instant static checks
          apiDiags = mapApiDiagnosticsToLint(docText, latestDiagnostics).map((d) => ({
            from: d.from,
            to: d.to,
            severity: d.severity,
            message: d.message,
            source: d.source
          }));
        }
      } else if (latestDiagnostics.length > 0) {
        apiDiags = mapApiDiagnosticsToLint(docText, latestDiagnostics).map((d) => ({
          from: d.from,
          to: d.to,
          severity: d.severity,
          message: d.message,
          source: d.source
        }));
      }

      if (reqSeq !== lintSeq) return lastCommittedDiagnostics;
      const next = [...staticDiags, ...apiDiags];
      lastCommittedDiagnostics = next;
      return next;
    },
    {
      delay: 400,
      needsRefresh: (update) =>
        update.transactions.some((tr) => tr.effects.some((e) => e.is(triggerRelint)))
    }
  );

  const editableComp = new Compartment();

  function clampOffset(offset: number, docLen: number): number {
    if (!Number.isFinite(offset)) return 0;
    return Math.max(0, Math.min(docLen, Math.floor(offset)));
  }

  function createEditorState(docText: string, anchorOffset?: number): EditorState {
    const clampedAnchor =
      anchorOffset !== undefined ? clampOffset(anchorOffset, docText.length) : undefined;
    return EditorState.create({
      doc: docText,
      selection: clampedAnchor !== undefined ? { anchor: clampedAnchor } : undefined,
      extensions: [
        lineNumbers(),
        lintGutter(),
        highlightActiveLine(),
        highlightActiveLineGutter(),
        history(),
        keymap.of([...defaultKeymap, ...historyKeymap]),
        pruvStreamLanguage,
        clauseHighlightStyle,
        autocompletion({
          override: [pruvCompletionSource],
          activateOnTyping: true,
          icons: true
        }),
        pruvHover,
        pruvLiveLinter,
        lineHighlightField,
        inlayHintsField,
        editableComp.of(EditorView.editable.of(true)),
        EditorView.updateListener.of((update) => {
          if (update.docChanged) {
            const next = update.state.doc.toString();
            ignoreExternalUpdate = true;
            value = next;
            onchange?.(next);
            queueMicrotask(() => {
              ignoreExternalUpdate = false;
              applyInlays(next, latestLineToSlots, latestShowInlayHints, latestReferenceSource);
            });
          }
        }),
        EditorView.domEventHandlers({
          mousemove(event, editorView) {
            const pos = editorView.posAtCoords({ x: event.clientX, y: event.clientY });
            if (pos == null) {
              onhoverline?.(null);
              return false;
            }
            const lineNo = editorView.state.doc.lineAt(pos).number;
            onhoverline?.(lineNo);
            return false;
          },
          mouseleave() {
            onhoverline?.(null);
            return false;
          }
        }),
        EditorView.theme(
          {
            '&': {
              height: '100%',
              backgroundColor: '#0B0E14',
              color: '#E2E8F0',
              fontFamily: 'var(--font-mono)',
              fontSize: '12px',
              lineHeight: '1.38'
            },
            '.cm-scroller': {
              overflow: 'auto',
              height: '100%',
              fontFamily: 'var(--font-mono)'
            },
            '.cm-content': {
              padding: '6px 0 10px 0',
              caretColor: '#F59E0B'
            },
            '.cm-cursor, .cm-dropCursor': {
              borderLeftColor: '#F59E0B'
            },
            '.cm-gutters': {
              backgroundColor: '#080A0F',
              color: '#4D586B',
              borderRight: '1px solid #181E28',
              paddingRight: '2px'
            },
            '.cm-gutter': {
              backgroundColor: '#080A0F'
            },
            '.cm-gutter-lint': {
              width: '12px',
              backgroundColor: '#080A0F'
            },
            '.cm-lineNumbers .cm-gutterElement': {
              minWidth: '30px',
              padding: '0 7px 0 6px',
              color: '#4D586B',
              fontSize: '11px',
              fontVariantNumeric: 'tabular-nums'
            },
            '.cm-activeLine': {
              backgroundColor: 'rgba(148, 163, 184, 0.045)'
            },
            '.cm-activeLineGutter': {
              backgroundColor: 'rgba(245, 158, 11, 0.08)',
              color: '#F59E0B'
            },
            '.cm-panels': {
              backgroundColor: '#0F1218',
              color: '#E2E8F0',
              borderColor: '#1E2530'
            },
            '&.cm-focused .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection': {
              backgroundColor: 'rgba(245, 158, 11, 0.22)'
            }
          },
          { dark: true }
        )
      ]
    });
  }

  onMount(() => {
    if (!containerEl) return;
    latestParams = params;
    lastParamsKey = serializeParams(params);
    latestDiagnostics = diagnostics;
    latestLiveLint = liveLintEnabled;
    latestLineToSlots = lineToSlots;
    latestReferenceSource = referenceSource;
    latestShowInlayHints = showInlayHints;
    lastFileKey = fileKey;

    const state = createEditorState(value);
    view = new EditorView({ state, parent: containerEl });
    applyDecorations(highlightedLines, errorLines);
    applyInlays(value, lineToSlots, showInlayHints, referenceSource);
  });

  function applyDecorations(linked: number[], errors: number[]) {
    if (!view) return;
    view.dispatch({
      effects: setHighlights.of({ linked, errors })
    });
  }

  function applyInlays(
    src: string,
    map: Record<number, number[]>,
    enabled: boolean,
    refSrc?: string
  ) {
    if (!view) return;
    const docText = view.state.doc.toString();
    const hints = enabled
      ? computeInlayHints(docText || src, map, Object.keys(map).length > 0, refSrc).filter(
          (hint) => hint.kind === 'op'
        )
      : [];
    view.dispatch({
      effects: setInlayHints.of(hints)
    });
  }

  $effect(() => {
    latestDiagnostics = diagnostics;
  });

  $effect(() => {
    latestLiveLint = liveLintEnabled;
  });

  $effect(() => {
    latestLineToSlots = lineToSlots;
  });

  $effect(() => {
    latestReferenceSource = referenceSource;
  });

  $effect(() => {
    latestShowInlayHints = showInlayHints;
  });

  $effect(() => {
    const nextFileKey = fileKey;
    const nextValue = value;
    if (!view) return;

    if (nextFileKey && nextFileKey !== lastFileKey) {
      lastFileKey = nextFileKey;
      lastParamsKey = serializeParams(params);
      lintSeq += 1;
      lastCommittedDiagnostics = [];
      ignoreExternalUpdate = false;
      const anchor =
        focusRequest && focusRequest.seq !== lastFocusSeq ? focusRequest.cursorOffset : undefined;
      view.setState(createEditorState(nextValue, anchor));
      applyDecorations(highlightedLines, errorLines);
      applyInlays(nextValue, lineToSlots, showInlayHints, referenceSource);
      return;
    }

    if (ignoreExternalUpdate) return;
    const current = view.state.doc.toString();
    if (current !== nextValue) {
      view.dispatch({
        changes: { from: 0, to: current.length, insert: nextValue },
        annotations: Transaction.addToHistory.of(false)
      });
    }
  });

  $effect(() => {
    latestParams = params;
    const nextKey = serializeParams(params);
    if (!view) {
      lastParamsKey = nextKey;
      return;
    }
    if (nextKey !== lastParamsKey) {
      lastParamsKey = nextKey;
      view.dispatch({ effects: triggerRelint.of(undefined) });
    }
  });

  $effect(() => {
    const req = focusRequest;
    if (!view || !req || req.seq === lastFocusSeq) return;
    lastFocusSeq = req.seq;
    const targetOffset = req.cursorOffset;
    const targetValue = value;
    requestAnimationFrame(() => {
      if (!view) return;
      if (view.state.doc.toString() !== targetValue) {
        view.dispatch({
          changes: { from: 0, to: view.state.doc.length, insert: targetValue },
          annotations: Transaction.addToHistory.of(false)
        });
      }
      if (targetOffset !== undefined) {
        const anchor = clampOffset(targetOffset, view.state.doc.length);
        view.dispatch({
          selection: { anchor },
          scrollIntoView: true
        });
      }
      view.focus();
    });
  });

  $effect(() => {
    applyDecorations(highlightedLines, errorLines);
  });

  $effect(() => {
    applyInlays(value, lineToSlots, showInlayHints, referenceSource);
  });

  export function focus(cursorOffset?: number) {
    if (!view) return;
    if (view.state.doc.toString() !== value) {
      view.dispatch({
        changes: { from: 0, to: view.state.doc.length, insert: value },
        annotations: Transaction.addToHistory.of(false)
      });
    }
    if (cursorOffset !== undefined) {
      const anchor = clampOffset(cursorOffset, view.state.doc.length);
      view.dispatch({
        selection: { anchor },
        scrollIntoView: true
      });
    }
    view.focus();
  }

  export function insertAtCursor(text: string) {
    if (!view) return;
    const { from, to } = view.state.selection.main;
    view.dispatch({
      changes: { from, to, insert: text },
      selection: { anchor: from + text.length }
    });
    view.focus();
  }

  export function clearDiagnostics() {
    lintSeq += 1;
    lastCommittedDiagnostics = [];
    if (!view) return;
    view.dispatch(setDiagnostics(view.state, []));
  }

  onDestroy(() => {
    view?.destroy();
    view = null;
  });
</script>

<div
  bind:this={containerEl}
  class="h-full w-full overflow-hidden bg-[#0B0E14]"
  data-testid="pruv-editor"
  aria-label=".pruv source code editor"
></div>
