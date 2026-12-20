<script lang="ts">
  import type { FeaturePhase } from "../../../core/framework/BaseFeature.ts";
  import type { JsonStore } from "../../../core/store/JsonStore.ts";
  import { KernelClient } from "../../../core/host/KernelClient.ts";
  import type { RegisterDraftParticipant } from "../../../ui/settings/DraftParticipant.ts";
  import { isDocumentRootIdentity } from "../policy/DocumentIdentity.ts";
  import { NODE_ID, type ImageFeatureConfig } from "../policy/parseImageConfig.ts";
  import ImageSettingsPanel from "./ImageSettingsPanel.svelte";

  interface Props {
    store: JsonStore<ImageFeatureConfig>;
    runtimePhase: FeaturePhase | "configured";
    t: (key: string, values?: Record<string, string | number>) => string;
    registerDraft?: RegisterDraftParticipant;
    globalSaving?: boolean;
  }
  let { store, runtimePhase, t, registerDraft, globalSaving = false }: Props = $props();
  const kernel = new KernelClient();

  async function validateDocument(rootID: string): Promise<{ id: string }> {
    if (!NODE_ID.test(rootID)) throw new Error(t("settings.invalidDocument"));
    const infoResponse = await kernel.post<{
      id?: string;
      rootID?: string;
      type?: string;
      box?: string;
    }>("/api/block/getBlockInfo", { id: rootID });
    const info = infoResponse.data;
    if (!isDocumentRootIdentity(info, rootID)) {
      throw new Error(t("settings.invalidDocument"));
    }
    return { id: rootID };
  }
</script>

<!-- Feature-owned entry point keeps settings available independently of runtime activation. -->
<ImageSettingsPanel {store} {runtimePhase} {validateDocument} {t} {registerDraft} {globalSaving} />
