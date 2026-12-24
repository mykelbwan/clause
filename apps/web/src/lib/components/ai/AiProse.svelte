<script lang="ts">
  import { parseMarkdown, type MarkdownInlineToken } from '$lib/ai';

  interface Props {
    text: string;
    class?: string;
  }

  let { text, class: className = '' }: Props = $props();

  const blocks = $derived(parseMarkdown(text));
</script>

{#snippet renderRuns(runs: MarkdownInlineToken[])}
  {#each runs as token, idx (idx)}
    {#if token.kind === 'bold'}
      <strong class="font-semibold text-[#F8FAFC]">{token.text}</strong>
    {:else if token.kind === 'code'}
      <code class="px-1 py-0.5 rounded bg-[#141A24] border border-hairline/80 font-mono text-[11px] text-cyanCtx">
        {token.text}
      </code>
    {:else}
      {token.text}
    {/if}
  {/each}
{/snippet}

{#if blocks.length > 0}
  <div class="space-y-2 text-[12px] text-[#E2E8F0] leading-relaxed break-words {className}">
    {#each blocks as block, bIdx (bIdx)}
      {#if block.kind === 'paragraph'}
        <p class="whitespace-pre-wrap">{@render renderRuns(block.runs)}</p>
      {:else if block.kind === 'ul'}
        <ul class="list-disc pl-4 space-y-1">
          {#each block.items as item, iIdx (iIdx)}
            <li>{@render renderRuns(item)}</li>
          {/each}
        </ul>
      {:else if block.kind === 'ol'}
        <ol class="list-decimal pl-4 space-y-1">
          {#each block.items as item, iIdx (iIdx)}
            <li>{@render renderRuns(item)}</li>
          {/each}
        </ol>
      {:else if block.kind === 'code'}
        <div class="rounded-md border border-hairline bg-[#080B10] overflow-hidden">
          {#if block.language}
            <div class="px-2.5 py-1 bg-[#0E1219] border-b border-hairline text-[9.5px] font-mono uppercase tracking-wider text-[#64748B]">
              {block.language}
            </div>
          {/if}
          <pre class="px-2.5 py-2 overflow-x-auto font-mono text-[11px] leading-[1.45] text-[#CBD5E1]"><code>{block.code}</code></pre>
        </div>
      {/if}
    {/each}
  </div>
{/if}
