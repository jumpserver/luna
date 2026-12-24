const menuSlots = {
  content:
    "w-max min-w-48 max-w-[calc(100vw-1rem)] sm:max-w-96 p-1 bg-[var(--app-surface-overlay)] text-[var(--app-fg)] rounded-[length:var(--app-radius)] ring-[var(--app-border)] shadow-[var(--theme-shadow-soft)] backdrop-blur-md",
  viewport: "relative overflow-y-auto flex-1",
  group: "p-1 isolate",
  label:
    "w-full flex items-center px-2 py-1 text-[11px] font-semibold text-[var(--app-muted)] uppercase tracking-[0.08em]",
  separator: "-mx-1 my-1 h-px bg-[var(--app-border)]",
  item: "mx-0.5 min-w-0 items-center px-3 py-1.5 rounded-[length:var(--app-radius)] leading-5 transition-colors duration-150 text-[var(--app-fg)] data-highlighted:bg-[var(--app-hover-soft)] data-[state=open]:bg-[var(--app-hover-soft)] data-highlighted:text-[var(--app-fg)] data-[state=open]:text-[var(--app-fg)]",
  itemLeadingIcon: "!size-[var(--app-ui-font-size)] shrink-0",
  itemTrailingIcon: "!size-[var(--app-ui-font-size)] shrink-0",
  itemWrapper: "min-w-0 flex-1 overflow-hidden",
  itemLabel: "block truncate text-sm"
};

export default defineAppConfig({
  app: {
    name: "JumpServer",
    author: "JumpServer",
    version: "5.2.0",
    repo: "https://github.com/jumpserver/clients"
  },
  componentsConfig: {
    header: {
      // 颜色现在通过 CSS 变量管理，在 main.css 中定义
      // 这里保留用于其他可能的配置
    },
    pages: {
      scrollBarLightThumbColor: "#D0D1D2",
      scrollBarDarkThumbColor: "#4A4A4A",
      scrollBarLightHoverColor: "#B8B9BA",
      scrollBarDarkHoverColor: "#6B6B6B",
      mainCardLightBackgroundColor: "#FAFAFA",
      mainCardDarkBackgroundColor: "#2C2C2C"
    },
    urlRegExp:
      /^(?:https?:\/\/(?:localhost|\d{1,3}(?:\.\d{1,3}){3}|\[[0-9a-fA-F:]+\]|(?:[a-zA-Z0-9-]+\.)+[a-zA-Z]{2,})(?::\d{1,5})?(?:[/?#]\S*)?|\d{1,3}(?:\.\d{1,3}){3}|\[[0-9a-fA-F:]+\])$/
  },
  ui: {
    fonts: false,
    colors: {
      primary: "primary",
      neutral: "zinc"
    },
    container: {
      base: "mx-0 w-full"
    },
    button: {
      slots: {
        base: "cursor-pointer rounded-[length:var(--app-radius)]"
      },
      compoundVariants: [
        {
          trailing: true,
          class: "aria-[haspopup=menu]:gap-1 aria-[haspopup=menu]:[&>[data-slot=trailingIcon]]:size-[0.9em]"
        },
        {
          color: "neutral",
          variant: ["outline", "subtle"],
          class: "in-data-[focus-input=pointer]:focus-visible:ring-accented"
        },
        {
          color: "neutral",
          variant: "ghost",
          class:
            "bg-transparent text-(--app-fg) hover:bg-(--app-hover-soft) active:bg-(--app-hover-strong) focus-visible:bg-(--app-hover-strong)"
        }
      ]
    },
    badge: {
      slots: {
        base: "!rounded-[length:var(--app-radius)]"
      }
    },
    switch: {
      slots: {
        base: "cursor-pointer disabled:cursor-not-allowed"
      }
    },
    checkbox: {
      slots: {
        base: "cursor-pointer",
        label: "cursor-pointer"
      }
    },
    kbd: {
      base: "!rounded-[length:min(var(--app-radius),3px)]",
      compoundVariants: [
        {
          color: "neutral",
          variant: "outline",
          class: "bg-(--app-hover-soft) text-(--app-text-secondary) ring-(--app-border)"
        }
      ]
    },
    toast: {
      slots: {
        root: "app-notification-card rounded-[length:var(--app-radius)] ring-0",
        wrapper: "w-0 min-w-0 flex-1 flex flex-col",
        description: "text-sm text-muted whitespace-pre-wrap break-words",
        icon: "mt-0.5 size-5 shrink-0",
        close: "size-6 shrink-0 justify-center cursor-pointer p-0 text-muted hover:text-highlighted",
        actions: "flex gap-1.5 shrink-0 flex-wrap"
      }
    },
    toaster: {
      slots: { viewport: "app-notification-viewport" }
    },
    formField: {
      slots: {
        root: "w-full"
      }
    },
    input: {
      slots: {
        root: "w-full",
        base: "rounded-[length:var(--app-radius)] bg-[var(--app-input-bg)] text-[var(--app-fg)] placeholder:text-[var(--app-muted)] ring-[var(--app-border)]"
      },
      variants: {
        size: {
          md: {
            leadingIcon: "size-[18px]",
            trailingIcon: "size-[18px]"
          }
        }
      }
    },
    textarea: {
      slots: {
        root: "w-full",
        base: "resize-none rounded-[length:var(--app-radius)] bg-[var(--app-input-bg)] text-[var(--app-fg)] placeholder:text-[var(--app-muted)] ring-[var(--app-border)]"
      }
    },
    select: {
      slots: {
        base: "min-w-0 rounded-[length:var(--app-radius)]",
        value: "min-w-0 truncate",
        content:
          "rounded-[length:var(--app-radius)] bg-[var(--app-surface-overlay)] text-[var(--app-fg)] ring-[var(--app-border)] shadow-[var(--theme-shadow-soft)] backdrop-blur-md",
        item: "min-w-0 rounded-[length:var(--app-radius)] data-highlighted:not-data-disabled:bg-[var(--app-hover-soft)] data-highlighted:not-data-disabled:before:hidden data-[state=checked]:bg-[var(--app-hover-soft)]",
        itemWrapper: "min-w-0 overflow-hidden",
        itemLabel: "block truncate"
      },
      variants: {
        size: {
          md: {
            leadingIcon: "size-[18px]",
            trailingIcon: "size-[18px]"
          }
        }
      }
    },
    accordion: {
      slots: {
        trigger: "cursor-pointer",
        item: "md:py-2"
      }
    },
    dropdownMenu: {
      slots: menuSlots
    },
    contextMenu: {
      slots: menuSlots
    },
    modal: {
      slots: {
        overlay: "fixed inset-0 bg-black/35 backdrop-blur-[2px]",
        content:
          "bg-[var(--app-surface-modal)] text-[var(--app-fg)] divide-y divide-[var(--app-modal-border)] flex flex-col focus:outline-none rounded-[length:var(--app-radius)] ring-1 ring-[var(--app-modal-border)] shadow-[var(--app-modal-shadow)]",
        header:
          "flex items-center gap-1.5 px-4 py-2 pe-12 sm:px-6 sm:pe-12 min-h-(--ui-header-height) min-w-0 bg-[var(--app-surface-modal)]",
        wrapper: "min-w-0 flex-1",
        body: "flex-1 p-4 sm:p-6 bg-[var(--app-surface-modal)]",
        footer: "flex items-center gap-1.5 p-4 sm:px-6 bg-[var(--app-surface-modal)]",
        title: "text-[length:calc(var(--app-ui-font-size)+3px)] leading-snug text-[var(--app-fg)] font-semibold",
        description: "text-sm leading-5 text-[var(--app-muted)] min-w-0 break-all",
        close: "absolute top-4 end-4 text-[var(--app-muted)] hover:text-[var(--app-fg)]"
      }
    },
    popover: {
      slots: {
        content:
          "bg-[var(--app-panel-bg)] text-[var(--app-fg)] shadow-[var(--theme-shadow-soft)] rounded-[length:var(--app-radius)] ring ring-[var(--app-border)] data-[state=open]:animate-[scale-in_100ms_ease-out] data-[state=closed]:animate-[scale-out_100ms_ease-in] origin-(--reka-popover-content-transform-origin) focus:outline-none pointer-events-auto backdrop-blur-md",
        arrow: "fill-[var(--app-panel-bg)] stroke-[var(--app-border)]"
      }
    },
    selectMenu: {
      slots: {
        base: "min-w-0 rounded-[length:var(--app-radius)]",
        value: "min-w-0 truncate",
        content:
          "rounded-[length:var(--app-radius)] bg-[var(--app-surface-overlay)] text-[var(--app-fg)] ring-[var(--app-border)] shadow-[var(--theme-shadow-soft)] backdrop-blur-md",
        input: "border-b border-[var(--app-border)]",
        viewport: "relative scroll-py-1 overflow-y-auto flex-1",
        group: "p-1 isolate",
        label:
          "w-full flex items-center px-2 py-1 text-[11px] font-semibold text-[var(--app-muted)] uppercase tracking-[0.08em]",
        separator: "-mx-1 my-1 h-px bg-[var(--app-border)]",
        item: "mx-0.5 min-w-0 rounded-[length:var(--app-radius)] px-3 py-2 text-sm text-[var(--app-fg)] transition-colors data-highlighted:not-data-disabled:bg-[var(--app-hover-soft)] data-highlighted:not-data-disabled:before:hidden data-[state=checked]:bg-[var(--app-hover-soft)]",
        itemWrapper: "min-w-0 overflow-hidden",
        itemLabel: "block truncate"
      },
      variants: {
        size: {
          md: {
            leadingIcon: "size-[18px]",
            trailingIcon: "size-[18px]"
          }
        }
      }
    },
    tabs: {
      slots: {
        list: "rounded-[length:var(--app-radius)]",
        indicator: "rounded-[length:var(--app-radius)]",
        trigger: "rounded-[length:var(--app-radius)]"
      }
    },
    card: {
      slots: {
        root: "rounded-[length:var(--app-radius)]"
      }
    },
    navigationMenu: {
      slots: {
        link: "cursor-pointer"
      },
      variants: {
        disabled: {
          true: {
            link: "cursor-text"
          }
        }
      }
    }
  }
});
