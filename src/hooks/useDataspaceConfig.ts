// Hook to fetch dataspace configuration from backend
import { useState, useEffect, useCallback } from "react";
import { supabase } from "@/integrations/supabase/client";
import { credentialRef, embeddedCredentialSlot } from "@/utils/credentialRef";
import {
  DataspaceConfig,
  PdcConfig,
  SoftwareResource,
  DataResource,
  ServiceChain,
  ResourceParameter,
  ApiResponseRepresentation,
  BasisInformation,
  ServiceChainService,
  ServiceChainEmbeddedResource,
  ExportApiConfig,
  OidcClientConfig,
  CustomVisualizationConfig,
  CustomVisualizationLibraryBundle,
  DataSelectionSettings,
  ProcessingPageSettings,
} from "@/types/dataspace";
import { Json } from "@/integrations/supabase/types";
import { resolveOrganizationPlaceholders } from "@/utils/placeholders";

// Helper to safely parse JSONB parameters array
const parseParameters = (params: Json | null): ResourceParameter[] => {
  if (!params || !Array.isArray(params)) return [];
  return params.map((p) => {
    if (typeof p === 'object' && p !== null && !Array.isArray(p)) {
      const obj = p as Record<string, Json>;
      return {
        paramName: String(obj.paramName || ''),
        paramValue: String(obj.paramValue || ''),
        paramAction: obj.paramAction ? String(obj.paramAction) : undefined,
        options: Array.isArray(obj.options) ? obj.options.map(String) : undefined,
        allowMultiple: typeof obj.allowMultiple === 'boolean' ? obj.allowMultiple : undefined,
      };
    }
    return { paramName: '', paramValue: '' };
  }).filter(p => p.paramName);
};

// Helper to safely parse API response representation
const parseApiResponseRepresentation = (data: Json | null): ApiResponseRepresentation => {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return {};
  return data as unknown as ApiResponseRepresentation;
};

// Helper to parse basis information
const parseBasisInformation = (data: Json | null): BasisInformation => {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return {};
  return data as unknown as BasisInformation;
};

// Helper to parse services array
const parseServices = (data: Json | null): ServiceChainService[] => {
  if (!data || !Array.isArray(data)) return [];
  return data.map((s) => {
    if (typeof s === 'object' && s !== null && !Array.isArray(s)) {
      const obj = s as Record<string, Json>;
      return {
        participant: String(obj.participant || ''),
        service: String(obj.service || ''),
        params: String(obj.params || ''),
        configuration: String(obj.configuration || ''),
        pre: Array.isArray(obj.pre) ? (obj.pre as unknown[]) : [],
      };
    }
    return { participant: '', service: '', params: '', configuration: '', pre: [] };
  });
};

// Helper to parse embedded resources array
const parseEmbeddedResources = (data: Json | null, chainId?: string): ServiceChainEmbeddedResource[] => {
  if (!data || !Array.isArray(data)) return [];
  return data.map((r) => {
    if (typeof r === 'object' && r !== null && !Array.isArray(r)) {
      const obj = r as Record<string, Json>;
      return {
        service_index: Number(obj.service_index || 0),
        resource_type: (String(obj.resource_type || 'data') as 'software' | 'data'),
        resource_url: String(obj.resource_url || ''),
        contract_url: String(obj.contract_url || ''),
        resource_name: obj.resource_name ? String(obj.resource_name) : null,
        resource_description: obj.resource_description ? String(obj.resource_description) : null,
        provider: obj.provider ? String(obj.provider) : null,
        service_offering: obj.service_offering ? String(obj.service_offering) : null,
        parameters: parseParameters(obj.parameters as Json),
        api_response_representation: parseApiResponseRepresentation(obj.api_response_representation as Json),
        visualization_type: obj.visualization_type ? String(obj.visualization_type) as 'upload_document' | 'manual_json_input' | 'data_api' : null,
        upload_url: obj.upload_url ? String(obj.upload_url) : null,
        upload_authorization: credentialRef('chains', chainId, embeddedCredentialSlot(obj.service_index, 'upload', obj.resource_url), obj.upload_authorization),
        result_url_source: (String(obj.result_url_source || 'contract') as 'contract' | 'fallback' | 'custom'),
        custom_result_url: obj.custom_result_url ? String(obj.custom_result_url) : null,
        result_authorization: credentialRef('chains', chainId, embeddedCredentialSlot(obj.service_index, 'result', obj.resource_url), obj.result_authorization),
        result_query_params: Array.isArray(obj.result_query_params)
          ? obj.result_query_params
              .map((p) => {
                if (typeof p === 'object' && p !== null && !Array.isArray(p)) {
                  const param = p as Record<string, Json>;
                  return {
                    paramName: String(param.paramName || ''),
                    paramValue: String(param.paramValue || ''),
                  };
                }
                return { paramName: '', paramValue: '' };
              })
              .filter((p) => p.paramName)
          : [],
        chain_role: obj.chain_role
          ? (String(obj.chain_role) as 'input' | 'intermediate' | 'purpose')
          : undefined,
      };
    }
    return {
      service_index: 0,
      resource_type: 'data' as const,
      resource_url: '',
      contract_url: '',
      resource_name: null,
      resource_description: null,
      provider: null,
      service_offering: null,
      parameters: [],
      api_response_representation: {},
      visualization_type: null,
      upload_url: null,
      upload_authorization: null,
      result_url_source: 'contract' as const,
      custom_result_url: null,
      result_authorization: null,
      result_query_params: [],
      chain_role: undefined,
    };
  }).filter(r => r.resource_url);
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const getResultPageExportApiConfigs = (features: unknown): ExportApiConfig[] => {
  if (!isRecord(features)) return [];
  const resultPage = isRecord(features.resultPage) ? features.resultPage : {};
  return Array.isArray(resultPage.exportApiConfigs)
    ? (resultPage.exportApiConfigs as unknown as ExportApiConfig[])
    : [];
};

const getResultPageOidcClients = (features: unknown): OidcClientConfig[] => {
  if (!isRecord(features)) return [];
  const resultPage = isRecord(features.resultPage) ? features.resultPage : {};
  return Array.isArray(resultPage.oidcClients)
    ? (resultPage.oidcClients as unknown as OidcClientConfig[])
    : [];
};

const getResultPageCustomVisualizations = (features: unknown): CustomVisualizationConfig[] => {
  if (!isRecord(features)) return [];
  const resultPage = isRecord(features.resultPage) ? features.resultPage : {};
  const bundles = Array.isArray(resultPage.customVisualizationLibraryBundles)
    ? (resultPage.customVisualizationLibraryBundles as unknown as CustomVisualizationLibraryBundle[])
    : [];
  return Array.isArray(resultPage.customVisualizations)
    ? (resultPage.customVisualizations as unknown as CustomVisualizationConfig[]).map((visualization) => ({
      ...visualization,
      library_bundle_files: visualization.library_source === "bundle"
        ? bundles.find((bundle) => bundle.id === visualization.library_bundle_id)?.library_files || []
        : visualization.library_bundle_files || [],
    }))
    : [];
};

const getDataSelectionSettings = (features: unknown): DataSelectionSettings | null => {
  if (!isRecord(features)) return null;
  const dataSelection = isRecord(features.dataSelection) ? features.dataSelection : {};
  return {
    customApiDebugOnly:
      typeof dataSelection.customApiDebugOnly === "boolean" ? dataSelection.customApiDebugOnly : true,
    customApiTargetSoftwareIds: Array.isArray(dataSelection.customApiTargetSoftwareIds)
      ? (dataSelection.customApiTargetSoftwareIds as string[])
      : [],
    customApiTargetServiceChainIds: Array.isArray(dataSelection.customApiTargetServiceChainIds)
      ? (dataSelection.customApiTargetServiceChainIds as string[])
      : [],
    uploadAllowMultipleFiles:
      typeof dataSelection.uploadAllowMultipleFiles === "boolean" ? dataSelection.uploadAllowMultipleFiles : true,
    uploadMaxFiles:
      typeof dataSelection.uploadMaxFiles === "number" && Number.isFinite(dataSelection.uploadMaxFiles)
        ? Math.max(1, Math.min(50, Math.round(dataSelection.uploadMaxFiles)))
        : 10,
    uploadMaxFileSizeMB:
      typeof dataSelection.uploadMaxFileSizeMB === "number" && Number.isFinite(dataSelection.uploadMaxFileSizeMB)
        ? Math.max(1, Math.min(1024, Math.round(dataSelection.uploadMaxFileSizeMB)))
        : 50,
    uploadAcceptedFileTypes:
      typeof dataSelection.uploadAcceptedFileTypes === "string" && dataSelection.uploadAcceptedFileTypes.trim()
        ? dataSelection.uploadAcceptedFileTypes
        : ".txt,.json,.pdf,.doc,.docx,.ppt,.pptx,.xls,.xlsx,.csv",
    dataPagePlugins: Array.isArray(dataSelection.dataPagePlugins)
      ? (dataSelection.dataPagePlugins as DataSelectionSettings["dataPagePlugins"])
      : [],
  };
};

const getProcessingPageSettings = (features: unknown): ProcessingPageSettings | null => {
  if (!isRecord(features)) return null;
  const processingPage = isRecord(features.processingPage) ? features.processingPage : {};
  const layoutRaw = processingPage.stepProgressLayout;
  const stepProgressLayout = layoutRaw === "vertical_right" ? "vertical_right" : "horizontal";
  const pendingWaitSecondsRaw = processingPage.pendingWaitSeconds;
  const pendingWaitSeconds =
    typeof pendingWaitSecondsRaw === "number" && Number.isFinite(pendingWaitSecondsRaw) && pendingWaitSecondsRaw > 0
      ? Math.round(pendingWaitSecondsRaw)
      : 60;
  const verticalStepBarTopText =
    typeof processingPage.verticalStepBarTopText === "string"
      ? processingPage.verticalStepBarTopText
      : "";

  return { pendingWaitSeconds, stepProgressLayout, verticalStepBarTopText };
};

export const useDataspaceConfig = (
  organizationId?: string,
  options?: { enabled?: boolean; globalFeaturesOverride?: Record<string, unknown> | null }
) => {
  const enabled = options?.enabled ?? true;
  const globalFeaturesOverride = options?.globalFeaturesOverride;
  const [config, setConfig] = useState<DataspaceConfig>({
    pdcConfig: null,
    softwareResources: [],
    dataResources: [],
    serviceChains: [],
    customVisualizations: [],
    dataSelectionSettings: null,
    processingPageSettings: null,
    placeholderValues: {},
    isLoading: true,
    error: null,
  });

  const fetchConfig = useCallback(async () => {
    if (!enabled) {
      setConfig((prev) => ({ ...prev, isLoading: false, error: null }));
      return;
    }

    setConfig((prev) => ({ ...prev, isLoading: true, error: null }));

    try {
      // Fetch all active PDC configs for execution settings.
      let pdcQuery = supabase
        .from("dataspace_configs")
        .select("*")
        .eq("is_active", true);
      if (organizationId) {
        pdcQuery = pdcQuery.eq("organization_id", organizationId);
      }
      const { data: allPdcData, error: pdcError } = await pdcQuery;

      if (pdcError) {
        console.error("Error fetching PDC config:", pdcError);
      }

      const { data: globalConfigData, error: globalConfigError } =
        organizationId && !globalFeaturesOverride
          ? await supabase
            .from("global_configs")
            .select("features")
            .eq("organization_id", organizationId)
            .maybeSingle()
          : { data: null, error: null };
      if (globalConfigError) {
        console.error("Error fetching result page settings:", globalConfigError);
      }
      const effectiveGlobalFeatures = globalFeaturesOverride ?? globalConfigData?.features;

      // Use the first config for PDC settings.
      const pdcData = allPdcData && allPdcData.length > 0 ? allPdcData[0] : null;

      // Fetch visible resources (software and data)
      let resourcesQuery = supabase
        .from("dataspace_params")
        .select("*")
        .eq("is_visible", true);
      if (organizationId) {
        resourcesQuery = resourcesQuery.eq("organization_id", organizationId);
      }
      const { data: resourcesData, error: resourcesError } = await resourcesQuery;

      if (resourcesError) {
        throw new Error(`Failed to fetch resources: ${resourcesError.message}`);
      }

      // Fetch visible service chains
      let chainsQuery = supabase
        .from("service_chains")
        .select("*")
        .eq("is_visible", true);
      if (organizationId) {
        chainsQuery = chainsQuery.eq("organization_id", organizationId);
      }
      const { data: chainsData, error: chainsError } = await chainsQuery;

      if (chainsError) {
        throw new Error(`Failed to fetch service chains: ${chainsError.message}`);
      }

      const legacyExportApiConfigs = (allPdcData || []).flatMap((d) =>
        Array.isArray(d.export_api_configs) ? d.export_api_configs as unknown as ExportApiConfig[] : []
      );
      const resultPageExportApiConfigs = getResultPageExportApiConfigs(effectiveGlobalFeatures);
      const resultPageFeatures = isRecord(effectiveGlobalFeatures) && isRecord(effectiveGlobalFeatures.resultPage)
        ? effectiveGlobalFeatures.resultPage : {};
      const exportApiConfigs = Array.isArray(resultPageFeatures.exportApiConfigs)
        ? resultPageExportApiConfigs
        : legacyExportApiConfigs;
      const oidcClients = getResultPageOidcClients(effectiveGlobalFeatures);
      const customVisualizations = getResultPageCustomVisualizations(effectiveGlobalFeatures);
      const dataSelectionSettings = getDataSelectionSettings(effectiveGlobalFeatures);
      const processingPageSettings = getProcessingPageSettings(effectiveGlobalFeatures);
      const effectiveOrganizationId = organizationId
        ?? pdcData?.organization_id
        ?? resourcesData?.[0]?.organization_id
        ?? chainsData?.[0]?.organization_id;
      let placeholderValues: Record<string, string> = {};
      try {
        placeholderValues = await resolveOrganizationPlaceholders(effectiveOrganizationId);
      } catch (placeholderError) {
        // Placeholder resolution should not hide the configured resources. Keep
        // unresolved values visible and report the failure for diagnostics.
        console.error("Error resolving organization placeholders:", placeholderError);
      }

      // Parse PDC config
      const pdcConfig: PdcConfig | null = pdcData
        ? {
            id: pdcData.id,
            name: pdcData.name,
            pdc_url: pdcData.pdc_url,
            bearer_token_secret_name: pdcData.bearer_token_secret_name,
            fallback_result_url: pdcData.fallback_result_url,
            fallback_result_authorization: credentialRef('configs', pdcData.id, 'fallback_result', (pdcData as unknown as { fallback_result_authorization?: string }).fallback_result_authorization),
            is_active: pdcData.is_active ?? true,
            organization_id: pdcData.organization_id,
            export_api_configs: exportApiConfigs,
            oidc_clients: oidcClients,
          }
        : null;

      // Parse software resources
      const softwareResources: SoftwareResource[] = (resourcesData || [])
        .filter((r) => r.resource_type === "software")
        .map((r) => ({
          id: r.id,
          resource_url: r.resource_url,
          contract_url: r.contract_url,
          resource_name: r.resource_name,
          resource_description: r.resource_description,
          resource_type: "software" as const,
          provider: r.provider,
          service_offering: r.service_offering,
          parameters: parseParameters(r.parameters),
          param_actions: r.param_actions || [],
          llm_context: (r as unknown as { llm_context?: string | null }).llm_context ?? null,
          is_visible: r.is_visible ?? true,
          organization_id: r.organization_id,
        }));

      // Parse data resources
      const dataResources: DataResource[] = (resourcesData || [])
        .filter((r) => r.resource_type === "data")
        .map((r) => ({
          id: r.id,
          resource_url: r.resource_url,
          contract_url: r.contract_url,
          resource_name: r.resource_name,
          resource_description: r.resource_description,
          resource_type: "data" as const,
          provider: r.provider,
          service_offering: r.service_offering,
          parameters: parseParameters(r.parameters),
          param_actions: r.param_actions || [],
          api_response_representation: parseApiResponseRepresentation(r.api_response_representation),
          upload_file: r.upload_file ?? false,
          is_visible: r.is_visible ?? true,
          visualization_type: r.visualization_type,
          organization_id: r.organization_id,
          upload_url: r.upload_url ?? null,
          upload_authorization: credentialRef('params', r.id, 'upload', r.upload_authorization),
          result_url_source: (r as unknown as { result_url_source?: string }).result_url_source as 'contract' | 'fallback' | 'custom' ?? 'contract',
          custom_result_url: (r as unknown as { custom_result_url?: string }).custom_result_url ?? null,
          result_authorization: credentialRef('params', r.id, 'result', (r as unknown as { result_authorization?: string }).result_authorization),
          result_query_params: ((r as unknown as { result_query_params?: Array<{ paramName: string; paramValue: string }> }).result_query_params) ?? [],
          visible_for_software_ids: ((r as unknown as { visible_for_software_ids?: string[] | null }).visible_for_software_ids) ?? [],
        }));

      // Parse service chains
      const serviceChains: ServiceChain[] = (chainsData || []).map((c) => ({
        id: c.id,
        catalog_id: c.catalog_id,
        contract_url: c.contract_url,
        services: parseServices(c.services),
        basis_information: parseBasisInformation(c.basis_information),
        llm_context: (c as unknown as { llm_context?: string | null }).llm_context ?? null,
        status: c.status || "active",
        is_visible: c.is_visible ?? true,
        visualization_type: c.visualization_type,
        organization_id: c.organization_id,
        config_id: c.config_id,
        embedded_resources: parseEmbeddedResources((c as unknown as { embedded_resources?: Json }).embedded_resources, c.id),
        result_url_source: ((c as unknown as { result_url_source?: string }).result_url_source as 'contract' | 'fallback' | 'custom') ?? 'contract',
        custom_result_url: (c as unknown as { custom_result_url?: string }).custom_result_url ?? null,
        result_authorization: credentialRef('chains', c.id, 'result', (c as unknown as { result_authorization?: string }).result_authorization),
        result_query_params: ((c as unknown as { result_query_params?: Array<{ paramName: string; paramValue: string }> }).result_query_params) ?? [],
      }));

      setConfig({
        pdcConfig,
        softwareResources,
        dataResources,
        serviceChains,
        customVisualizations,
        dataSelectionSettings,
        processingPageSettings,
        placeholderValues,
        isLoading: false,
        error: null,
      });
    } catch (err) {
      console.error("Error fetching dataspace config:", err);
      setConfig((prev) => ({
        ...prev,
        isLoading: false,
        error: err instanceof Error ? err.message : "Unknown error",
      }));
    }
  }, [enabled, organizationId, globalFeaturesOverride]);

  useEffect(() => {
    fetchConfig();
  }, [fetchConfig, enabled]);

  return { ...config, refetch: fetchConfig };
};

export default useDataspaceConfig;
