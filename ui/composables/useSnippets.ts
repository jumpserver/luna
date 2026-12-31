import type { CommandSnippetPayload } from "~/composables/useApiRequest";
import type { SnippetVariableDefinition } from "~/utils/snippetVariables";
import { writeKokoTerminalCommand } from "#koko";
import { useKokoTerminalBroadcast } from "#koko/composables/terminal/useTerminalBroadcast";
import TerminalSnippetVariablesModal from "~/components/Modal/terminalSnippetVariables.vue";
import {
  createCommandSnippet,
  deleteCommandSnippet,
  getCommandSnippetVariableForm,
  updateCommandSnippet
} from "~/composables/useApiRequest";
import { useUserInfoStore } from "~/store/modules/userInfo";
import {
  normalizeSnippetVariableDefinitions,
  normalizeSnippetVariableFields,
  snippetHasVariables
} from "~/utils/snippetVariables";

export interface SnippetModule {
  value: string;
  label: string;
}

export interface Snippet {
  id: string;
  name: string;
  args: string;
  module: SnippetModule;
  variable: SnippetVariableDefinition[];
  comment: string;
  createdBy: string;
}

const rawList = (value: unknown): any[] =>
  Array.isArray(value) ? value : Array.isArray((value as any)?.results) ? (value as any).results : [];

const normalizeSnippet = (raw: any): Snippet | null => {
  const id = String(raw?.id || "");
  if (!id) return null;

  return {
    id,
    name: String(raw?.name || id),
    args: String(raw?.args || ""),
    module: {
      value: String(raw?.module?.value || raw?.module || ""),
      label: String(raw?.module?.label || raw?.module || "")
    },
    variable: normalizeSnippetVariableDefinitions(raw?.variable),
    comment: String(raw?.comment || ""),
    createdBy: String(raw?.created_by || "")
  };
};

export const useSnippets = () => {
  const userInfoStore = useUserInfoStore();
  const { loggedIn, currentAccountId } = storeToRefs(userInfoStore);
  const snippets = useState<Snippet[]>("sidebar-snippets", () => []);
  const loading = useState<boolean>("sidebar-snippets-loading", () => false);
  const saving = ref(false);

  const load = async () => {
    if (!loggedIn.value || loading.value) return;
    loading.value = true;
    try {
      const data = await getCommandSnippets();
      snippets.value = rawList(data)
        .map(normalizeSnippet)
        .filter((snippet): snippet is Snippet => !!snippet);
    } finally {
      loading.value = false;
    }
  };

  const save = async (payload: CommandSnippetPayload, original?: { scriptId?: string; [key: string]: unknown }) => {
    saving.value = true;
    try {
      const result = original?.scriptId
        ? await updateCommandSnippet(
            original.scriptId,
            Object.fromEntries(Object.entries(payload).filter(([key, value]) => value !== original[key]))
          )
        : await createCommandSnippet(payload);
      await load();
      return result;
    } finally {
      saving.value = false;
    }
  };

  const remove = async (id: string) => {
    await deleteCommandSnippet(id);
    snippets.value = snippets.value.filter((snippet) => snippet.id !== id);
  };

  const loadVariableForm = async (id: string) =>
    normalizeSnippetVariableFields(await getCommandSnippetVariableForm(id));

  watch([loggedIn, currentAccountId], () => {
    snippets.value = [];
  });

  return { snippets, loading, saving, load, save, remove, loadVariableForm };
};

/** History entries are literal commands, even when they contain template syntax. */
export const useTerminalSnippetWriter = () => {
  const { t } = useI18n();
  const toast = useToast();
  const overlay = useOverlay();
  const { broadcast } = useKokoTerminalBroadcast();
  const { activePaneId } = useWorkspaceTabs();

  return async (snippet: Pick<Snippet, "name" | "args" | "variable"> | string, paneId: string, run: boolean) => {
    const script = typeof snippet === "string" ? null : snippet;
    let command = typeof snippet === "string" ? snippet : snippet.args;
    const group = broadcast.value;
    const count = group?.sourceId === paneId ? group.targetIds.length + 1 : 1;
    const hasVariables = script && (script.variable.length > 0 || snippetHasVariables(command));
    const riskyPaste =
      !run &&
      Array.from(command.replace(/\r?\n$/, "")).some((char) => {
        const code = char.codePointAt(0) ?? 0;
        return code < 32 || code === 127;
      });
    if (hasVariables || count > 1 || riskyPaste) {
      const modal = overlay.create(TerminalSnippetVariablesModal, { destroyOnClose: true });
      const rendered = await modal.open({
        name: hasVariables ? script.name : "",
        command,
        variables: script?.variable ?? [],
        count,
        run,
        riskyPaste
      }).result;
      if (rendered == null) return false;
      command = rendered;
    }
    if (activePaneId.value === paneId && group === broadcast.value && writeKokoTerminalCommand(paneId, command, run))
      return true;
    toast.add({ title: t("Snippets.TerminalUnavailable"), color: "warning", icon: "i-lucide-circle-alert" });
    return false;
  };
};
