import { useSettingManager } from "~/composables/useSettingManager";
import { SIDEBAR_SECTION_KEYS } from "~/composables/useSidebarSections";
import { useUserInfoStore } from "~/store/modules/userInfo";

export function useSidebarSectionControls(workbench = useOptionalWorkbench()) {
  const { t } = useI18n();
  const user = useUserInfoStore();
  const { sidebarSections, setSidebarSections } = useSettingManager();
  const allowSnippets = computed(() => user.currentUser?.commandExecutionEnabled === true);
  const allowCredentials = computed(() => workbench?.allowed.value.credentials === true);
  const effectiveSidebarSections = computed(() => {
    const sections = {
      ...sidebarSections.value,
      snippets: allowSnippets.value && sidebarSections.value.snippets,
      credentials: allowCredentials.value && sidebarSections.value.credentials
    };
    if (!Object.values(sections).some(Boolean)) sections.assets = true;
    return sections;
  });

  const sectionItems = computed(() => {
    const sections = effectiveSidebarSections.value;
    const onlyOne = Object.values(sections).filter(Boolean).length === 1;
    const items = {
      assets: { label: t("Menu.AuthorizedTree"), icon: "i-lucide-folder-tree" },
      favorites: { label: t("Menu.Favorite"), icon: "i-lucide-star" },
      snippets: { label: t("Menu.Snippets"), icon: "i-lucide-scroll-text" },
      credentials: { label: t("Account.PersonalCredential"), icon: "i-lucide-key-round" }
    };
    return SIDEBAR_SECTION_KEYS.filter(
      (key) => (key !== "snippets" || allowSnippets.value) && (key !== "credentials" || allowCredentials.value)
    ).map((key) => ({
      ...items[key],
      key,
      type: "checkbox" as const,
      checked: sections[key],
      disabled: sections[key] && onlyOne,
      onUpdateChecked(checked: boolean) {
        if (checked === sections[key] || (!checked && onlyOne)) return;
        setSidebarSections({ [key]: checked });
      }
    }));
  });

  const hasSearchableSection = computed(
    () => effectiveSidebarSections.value.assets || effectiveSidebarSections.value.favorites
  );
  return { effectiveSidebarSections, sectionItems, hasSearchableSection };
}
