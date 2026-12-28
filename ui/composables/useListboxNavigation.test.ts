import { describe, expect, it } from "vitest";
import { nextTick, shallowRef } from "vue";
import { useListboxNavigation } from "~/composables/useListboxNavigation";

const list = (...keys: string[]) => keys.map((key) => ({ key, value: key.toUpperCase() }));

describe("listbox navigation", () => {
  it("moves through the options and wraps around in both directions", () => {
    const options = shallowRef(list("a", "b", "c"));
    const navigation = useListboxNavigation(() => options.value);
    expect(navigation.active.value).toBeUndefined();

    navigation.move(1);
    expect(navigation.active.value).toBe("A");
    navigation.move(1);
    navigation.move(1);
    navigation.move(1);
    expect(navigation.active.value).toBe("A");

    navigation.move(-1);
    expect(navigation.active.value).toBe("C");
    navigation.clear();
    navigation.move(-1);
    expect(navigation.active.value).toBe("C");
  });

  it("clears the active option when the list changes, but not when it is only rebuilt", async () => {
    const options = shallowRef(list("a", "b"));
    const navigation = useListboxNavigation(() => options.value);
    navigation.setActive("b");

    options.value = list("a", "b");
    await nextTick();
    expect(navigation.activeKey.value).toBe("b");

    options.value = list("a", "c");
    await nextTick();
    expect(navigation.activeKey.value).toBeNull();
    expect(navigation.active.value).toBeUndefined();
  });

  it("does nothing on an empty list or for a key that is not in the list", () => {
    const navigation = useListboxNavigation(() => []);
    navigation.move(1);
    expect(navigation.activeKey.value).toBeNull();
    navigation.setActive("a");
    expect(navigation.activeKey.value).toBeNull();
  });
});
