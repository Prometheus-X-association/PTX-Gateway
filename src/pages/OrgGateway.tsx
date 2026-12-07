import { useState, useCallback, useMemo, useEffect, useRef } from "react";
import { useRagWorker } from "@/lib/useRagWorker";
import { useParams, useNavigate, useSearchParams } from "react-router-dom";
import { Sparkles, Loader2, AlertCircle, ArrowLeft } from "lucide-react";
import StepIndicator from "@/components/StepIndicator";
import AnalyticsSelection from "@/components/AnalyticsSelection";
import DataSelection from "@/components/DataSelection";
import ProcessingView from "@/components/ProcessingView";
import ResultsView from "@/components/ResultsView";
import DataspaceConfigPage from "@/components/DataspaceConfigPage";
import HumanValidationPage from "@/components/HumanValidationPage";
import { ProcessSessionProvider } from "@/contexts/ProcessSessionContext";
import { useProcessSession } from "@/contexts/ProcessSessionContext";
import { resolveResultUrl, ResultUrlInfo } from "@/utils/resultUrlResolver";
import { buildRagDocStorageKey, clearAllRagDocsFromStorage, saveRagDocToStorage } from "@/utils/ragDocStorage";
import { clearAllSourceDocuments } from "@/utils/sourceDocumentStorage";
import { generatePdcPayload, PdcPayload } from "@/utils/pdcPayloadGenerator";
import { useAuth } from "@/contexts/AuthContext";
import UserMenu from "@/components/UserMenu";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { AnalyticsOption, CredentialPluginConfig, CustomVisualizationConfig, CustomVisualizationLibraryBundle, DataResource, DataSelectionSettings, ExportApiConfig, PdcConfig, ProcessingPageSettings, SoftwareResource, ServiceChain } from "@/types/dataspace";
import { UploadConfig } from "@/components/DocumentUploadZone";
import { supabase } from "@/integrations/supabase/client";
import { Json } from "@/integrations/supabase/types";
import { applyOrganizationVisualizationSettings, getVisualizationSettingsFromOrgSettings } from "@/utils/visualizationSettings";
import { getParamValuesMap } from "@/types/dataspace";
import { resolveOrganizationPlaceholders, resolveRuntimePlaceholder } from "@/utils/placeholders";
import { resolveChatUploadConfig } from "@/utils/chatUploadConfig";
import { credentialRef, embeddedCredentialSlot } from "@/utils/credentialRef";

interface SelectedDataType {
  files: File[];
  apis: string[];
  textData: string;
  customApiUrl: string;
  apiParams: Record<string, Record<string, string>>;
  selectedDataResources: DataResource[];
  uploadConfig?: UploadConfig;
  uploadResourceParams?: Record<string, string>;
  resourceParams?: Record<string, Record<string, string>>;
  uploadConfigs?: Record<string, UploadConfig>;
  manualJsonData?: string;
  serviceChainResourceParams?: Record<string, Record<string, string>>;
  processSessionId?: string;
}

interface Organization {
  id: string;
  name: string;
  slug: string;
  settings?: Record<string, unknown> | null;
}

const findPreselectedAnalytics = (
  searchParams: URLSearchParams,
  softwareResources: SoftwareResource[],
  serviceChains: ServiceChain[],
): AnalyticsOption | null => {
  const softwareId = searchParams.get("software_id");
  const softwareUrl = searchParams.get("software_url");
  const serviceChainId = searchParams.get("service_chain_id");
  const catalogId = searchParams.get("catalog_id");

  if (softwareId) {
    const match = softwareResources.find((item) => item.id === softwareId);
    if (match) return { type: "software", data: match };
  }

  if (softwareUrl) {
    const match = softwareResources.find((item) => item.resource_url === softwareUrl);
    if (match) return { type: "software", data: match };
  }

  if (serviceChainId) {
    const match = serviceChains.find((item) => item.id === serviceChainId);
    if (match) return { type: "serviceChain", data: match };
  }

  if (catalogId) {
    const match = serviceChains.find((item) => item.catalog_id === catalogId);
    if (match) return { type: "serviceChain", data: match };
  }

  return null;
};

const hasPreselectionTarget = (searchParams: URLSearchParams): boolean =>
  Boolean(
    searchParams.get("software_id") ||
    searchParams.get("software_url") ||
    searchParams.get("service_chain_id") ||
    searchParams.get("catalog_id")
  );

const buildPreselectedQueryParams = (
  searchParams: URLSearchParams,
  option: AnalyticsOption,
  sessionId: string,
  placeholderValues: Record<string, string>,
): Record<string, string> => {
  if (option.type !== "software") return {};

  const defaults = getParamValuesMap(option.data.parameters);
  const next: Record<string, string> = {};

  Object.entries(defaults).forEach(([key, value]) => {
    next[key] = resolveRuntimePlaceholder(value, sessionId, placeholderValues);
  });

  Object.keys(defaults).forEach((key) => {
    const incoming = searchParams.get(key);
    if (incoming !== null) {
      next[key] = incoming;
    }
  });

  return next;
};

// Helper functions for parsing (same as useDataspaceConfig)
const parseParameters = (params: Json | null): { paramName: string; paramValue: string; paramAction?: string; options?: string[]; allowMultiple?: boolean }[] => {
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

const parseApiResponseRepresentation = (data: Json | null) => {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return {};
  return data as unknown as DataResource['api_response_representation'];
};

const parseBasisInformation = (data: Json | null) => {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return {};
  return data as unknown as ServiceChain['basis_information'];
};

const parseServices = (data: Json | null): ServiceChain['services'] => {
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
const parseEmbeddedResources = (data: Json | null, chainId?: string): ServiceChain['embedded_resources'] => {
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

type OrgFlowStep = "processing" | "results";

interface PersistedOrgFlowState {
  step: OrgFlowStep;
  sessionId: string;
  analyticsType: string;
  analyticsTargetId?: string | null;
  pdcPayload: PdcPayload | null;
  resultUrlInfo: ResultUrlInfo | null;
  llmPromptContext?: string | null;
  forcedResultData?: unknown;
  forcedResultNotice?: string | null;
  updatedAt: number;
}

const getOrgFlowStorageKey = (slug: string) => `ptx_org_gateway_flow_${slug.toLowerCase()}`;

const readPersistedOrgFlow = (slug: string): PersistedOrgFlowState | null => {
  if (typeof window === "undefined") return null;
  const raw = localStorage.getItem(getOrgFlowStorageKey(slug));
  if (!raw) return null;
  try {
    return JSON.parse(raw) as PersistedOrgFlowState;
  } catch {
    return null;
  }
};

const writePersistedOrgFlow = (slug: string, flow: PersistedOrgFlowState): void => {
  if (typeof window === "undefined") return;
  localStorage.setItem(getOrgFlowStorageKey(slug), JSON.stringify(flow));
};

const clearPersistedOrgFlow = (slug: string): void => {
  if (typeof window === "undefined") return;
  localStorage.removeItem(getOrgFlowStorageKey(slug));
};

const getAnalyticsTargetId = (option: AnalyticsOption | null): string | null => {
  if (!option) return null;
  return option.type === "software"
    ? `software:${option.data.id}`
    : `serviceChain:${option.data.id}`;
};

const inferAnalyticsTargetIdFromPayload = (
  payload: PdcPayload | null | undefined,
  softwareResources: SoftwareResource[],
  serviceChains: ServiceChain[],
): string | null => {
  if (!payload) return null;

  if (payload.serviceChainId) {
    const serviceChain = serviceChains.find((item) =>
      item.catalog_id === payload.serviceChainId || item.contract_url === payload.contract
    );
    if (serviceChain) return `serviceChain:${serviceChain.id}`;
  }

  const purposeResource = payload.purposes?.[0]?.resource;
  const software = softwareResources.find((item) =>
    item.contract_url === payload.contract &&
    (!purposeResource || item.resource_url === purposeResource)
  );
  return software ? `software:${software.id}` : null;
};

const isEmbeddedFrame = (): boolean => {
  if (typeof window === "undefined") return false;
  try {
    return window.self !== window.top;
  } catch {
    return true;
  }
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const getCredentialPlugins = (features: unknown): CredentialPluginConfig[] => {
  if (!isRecord(features)) return [];
  const analyticsPage = isRecord(features.analyticsPage) ? features.analyticsPage : {};
  return Array.isArray(analyticsPage.credentialPlugins)
    ? (analyticsPage.credentialPlugins as unknown as CredentialPluginConfig[])
    : [];
};

const getResultPageExportApiConfigs = (features: unknown): ExportApiConfig[] => {
  if (!isRecord(features)) return [];
  const resultPage = isRecord(features.resultPage) ? features.resultPage : {};
  return Array.isArray(resultPage.exportApiConfigs)
    ? (resultPage.exportApiConfigs as unknown as ExportApiConfig[])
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
  const pendingWaitSeconds =
    typeof processingPage.pendingWaitSeconds === "number" &&
    Number.isFinite(processingPage.pendingWaitSeconds) &&
    processingPage.pendingWaitSeconds > 0
      ? Math.round(processingPage.pendingWaitSeconds)
      : 60;
  const verticalStepBarTopText =
    typeof processingPage.verticalStepBarTopText === "string"
      ? processingPage.verticalStepBarTopText
      : "";
  return { pendingWaitSeconds, stepProgressLayout, verticalStepBarTopText };
};

const buildDummySkillResult = (error: unknown, organizationName: string) => {
  const categories = [
    "Data Management",
    "AI Engineering",
    "Analytics",
    "Security",
    "Integration",
    "Operations",
    "Compliance",
    "Visualization",
  ];

  const skills = Array.from({ length: 100 }, (_, index) => {
    const skillNumber = String(index + 1).padStart(3, "0");
    const category = categories[index % categories.length];

    return {
      id: `skill-${skillNumber}`,
      profile: {
        name: `Gateway Skill ${skillNumber}`,
        description: `Dummy capability generated for fallback visualization when PDC execution fails. Skill ${skillNumber} focuses on ${category.toLowerCase()} workflows.`,
        category,
      },
      details: {
        level: (index % 5) + 1,
        tags: [
          "dummy",
          "fallback",
          category.toLowerCase().replace(/\s+/g, "_"),
          `batch_${Math.floor(index / 10) + 1}`,
        ],
      },
    };
  });

  return {
    meta: {
      is_dummy_data: true,
      warning: "Dummy data is shown because PDC execution failed. Do not use this data for production decisions.",
      generated_at: new Date().toISOString(),
      organization: organizationName,
      total_skills: skills.length,
      error_summary: error instanceof Error ? error.message : String(error ?? "Unknown error"),
    },
    data: {
      skills_catalog: {
        categories,
        skills,
      },
    },
  };
};

const OrgGatewayContent = ({
  organization,
  pdcConfig,
  orgExecutionToken,
  customVisualizations,
  dataSelectionSettings,
  processingPageSettings,
  verticalStepBarTopText,
  allowContinueOnPdcError,
  softwareResources,
  dataResources,
  serviceChains,
  credentialPlugins,
  placeholderValues,
}: {
  organization: Organization;
  pdcConfig: PdcConfig | null;
  orgExecutionToken: string | null;
  customVisualizations: CustomVisualizationConfig[];
  dataSelectionSettings: DataSelectionSettings | null;
  processingPageSettings: ProcessingPageSettings | null;
  verticalStepBarTopText: string;
  allowContinueOnPdcError: boolean;
  softwareResources: SoftwareResource[];
  dataResources: DataResource[];
  serviceChains: ServiceChain[];
  credentialPlugins: CredentialPluginConfig[];
  placeholderValues: Record<string, string>;
}) => {
  const [searchParams] = useSearchParams();
  const { user, isAuthenticated
 } = useAuth();
  const isDebugMode = !!user?.isDebugMode;
  const showConfigPage = isDebugMode;
  const showHumanValidation = isDebugMode;

  const { sessionId, resetSession } = useProcessSession();

  // RAG worker — created once, lives for the lifetime of this gateway session
  const rag = useRagWorker();
  // Stores the localStorage key for persisting document content; set in handleDataSelect
  // so the onExtractedContent PDF callback can reuse it
  const ragDocKeyRef = useRef<string | null>(null);
  // Full document text available for the current session (passed to ResultsView → ChatDrawer)
  const [sessionDocText, setSessionDocText] = useState<string | null>(null);

  // Build dynamic steps based on config
  const steps = useMemo(() => {
    const baseSteps = ["Select Type", "Choose Data", "Processing", "Results"];
    const dynamicSteps = [...baseSteps];

    if (showHumanValidation) {
      dynamicSteps.splice(2, 0, "Validation");
    }
    if (showConfigPage) {
      dynamicSteps.unshift("Config");
    }

    return dynamicSteps;
  }, [showConfigPage, showHumanValidation]);

  const [currentStep, setCurrentStep] = useState(0);
  const [transitionDirection, setTransitionDirection] = useState<"forward" | "back">("forward");
  const [selectedAnalytics, setSelectedAnalytics] = useState<AnalyticsOption | null>(null);
  const [analyticsQueryParams, setAnalyticsQueryParams] = useState<Record<string, string>>({});
  const [selectedData, setSelectedData] = useState<SelectedDataType | null>(null);
  const activeProcessSessionId = selectedData?.processSessionId ?? sessionId;
  const chatUploadConfig = useMemo(
    () => resolveChatUploadConfig(selectedData?.uploadConfig, dataResources, activeProcessSessionId),
    [selectedData?.uploadConfig, dataResources, activeProcessSessionId],
  );
  const effectiveAnalyticsQueryParams = useMemo(() => {
    if (!selectedData?.processSessionId || selectedData.processSessionId === sessionId) {
      return analyticsQueryParams;
    }
    const remapped: Record<string, string> = {};
    Object.entries(analyticsQueryParams).forEach(([key, value]) => {
      remapped[key] = value === sessionId ? selectedData.processSessionId! : value;
    });
    return remapped;
  }, [analyticsQueryParams, selectedData?.processSessionId, sessionId]);
  const [persistedFlow, setPersistedFlow] = useState<PersistedOrgFlowState | null>(null);
  const [processingFailed, setProcessingFailed] = useState(false);
  const [forcedResultData, setForcedResultData] = useState<unknown | null>(null);
  const [forcedResultNotice, setForcedResultNotice] = useState<string | null>(null);
  const hasPreselection = hasPreselectionTarget(searchParams);
  const skipSelection = hasPreselection && searchParams.get("skip_selection") !== "false";

  // Calculate actual step indices based on config
  const getStepIndex = useCallback((stepName: string): number => {
    return steps.indexOf(stepName);
  }, [steps]);

  const goToStep = useCallback((nextStep: number) => {
    setCurrentStep((prevStep) => {
      if (nextStep === prevStep) return prevStep;
      setTransitionDirection(nextStep > prevStep ? "forward" : "back");
      return nextStep;
    });
  }, []);

  const analyticsDisplayName = useMemo((): string => {
    if (!selectedAnalytics) return "";
    if (selectedAnalytics.type === "software") {
      return selectedAnalytics.data.resource_name || "Analytics";
    }
    return selectedAnalytics.data.basis_information?.name || selectedAnalytics.data.catalog_id;
  }, [selectedAnalytics]);

  const llmPromptContext = useMemo((): string | null => {
    if (!selectedAnalytics) return null;
    return selectedAnalytics.type === "software"
      ? (selectedAnalytics.data.llm_context ?? null)
      : (selectedAnalytics.data.llm_context ?? null);
  }, [selectedAnalytics]);

  const clearBrowserDocuments = useCallback(async () => {
    await clearAllSourceDocuments();
    clearAllRagDocsFromStorage();
  }, []);

  const handleAnalyticsSelect = async (option: AnalyticsOption) => {
    // New process session starts when user picks software/service chain.
    await clearBrowserDocuments();
    resetSession();
    clearPersistedOrgFlow(organization.slug);
    setPersistedFlow(null);
    setProcessingFailed(false);
    setForcedResultData(null);
    setForcedResultNotice(null);
    setSelectedAnalytics(option);
    setAnalyticsQueryParams({});
  };

  const handleDataSelect = (data: SelectedDataType) => {
    setProcessingFailed(false);
    setForcedResultData(null);
    setForcedResultNotice(null);
    setSelectedData(data);

    // Compute the result URL from the incoming data so we have a stable storage key
    // even though selectedData state hasn't propagated yet.
    const sessionId = data.processSessionId ?? activeProcessSessionId;
    const resolvedResultUrl = selectedAnalytics
      ? resolveResultUrl(
          selectedAnalytics,
          data.selectedDataResources,
          data.apiParams,
          data.uploadResourceParams,
          sessionId,
          pdcConfig?.fallback_result_url || undefined,
          pdcConfig?.fallback_result_authorization || undefined,
          data.resourceParams,
          placeholderValues,
        )
      : null;
    const ragDocKey = buildRagDocStorageKey(resolvedResultUrl, organization.id);
    // Keep the key in a ref so the onExtractedContent callback can use it for PDF uploads
    ragDocKeyRef.current = ragDocKey;

    // Only index explicit user-provided text/JSON as document context.
    // selectedDataResources are platform metadata (contracts, API configs) — not user documents.
    // Actual uploaded file content arrives later via onExtractedContent from DocumentUploadZone.
    const docParts: string[] = [];
    if (data.textData?.trim()) docParts.push(data.textData.trim());
    if (data.manualJsonData?.trim()) docParts.push(data.manualJsonData.trim());
    if (docParts.length > 0) {
      const combined = docParts.join("\n\n");
      rag.indexData(combined, "document");
      setSessionDocText(combined);
      if (ragDocKey) saveRagDocToStorage(ragDocKey, combined);
    }

    goToStep(getStepIndex(showHumanValidation ? "Validation" : "Processing"));
  };

  const handleValidationApprove = () => {
    setProcessingFailed(false);
    setForcedResultData(null);
    setForcedResultNotice(null);
    goToStep(getStepIndex("Processing"));
  };

  const handleValidationReject = () => {
    goToStep(getStepIndex("Choose Data"));
  };

  const handleProcessingComplete = useCallback(() => {
    setProcessingFailed(false);
    setForcedResultData(null);
    setForcedResultNotice(null);
    goToStep(getStepIndex("Results"));
  }, [getStepIndex, goToStep]);

  const handleProcessingError = useCallback((error: unknown) => {
    console.error("Processing error:", error);
    setProcessingFailed(true);
    setForcedResultData(null);
    setForcedResultNotice(null);
    clearPersistedOrgFlow(organization.slug);
    setPersistedFlow(null);
  }, [organization.slug]);

  const handleProcessingBack = useCallback(() => {
    setProcessingFailed(false);
    clearPersistedOrgFlow(organization.slug);
    setPersistedFlow(null);
    setForcedResultData(null);
    setForcedResultNotice(null);

    const processingIndex = getStepIndex("Processing");
    const previousIndex = Math.max(0, processingIndex - 1);
    goToStep(previousIndex);
  }, [organization.slug, getStepIndex, goToStep]);

  useEffect(() => {
    if (!skipSelection || selectedAnalytics) return;

    const preselected = findPreselectedAnalytics(searchParams, softwareResources, serviceChains);
    if (!preselected) return;

    let cancelled = false;
    const startPreselectedFlow = async () => {
      await clearBrowserDocuments();
      if (cancelled) return;
      resetSession();
      clearPersistedOrgFlow(organization.slug);
      setPersistedFlow(null);
      setProcessingFailed(false);
      setForcedResultData(null);
      setForcedResultNotice(null);
      setSelectedAnalytics(preselected);
      setAnalyticsQueryParams(buildPreselectedQueryParams(searchParams, preselected, sessionId, placeholderValues));
      goToStep(getStepIndex("Choose Data"));
    };
    void startPreselectedFlow();
    return () => {
      cancelled = true;
    };
  }, [
    skipSelection,
    selectedAnalytics,
    searchParams,
    softwareResources,
    serviceChains,
    resetSession,
    organization.slug,
    sessionId,
    placeholderValues,
    getStepIndex,
    goToStep,
    clearBrowserDocuments,
  ]);

  const analyticsTargetId = useMemo(
    () => getAnalyticsTargetId(selectedAnalytics),
    [selectedAnalytics],
  );

  // Generate PDC payload when we have analytics and data selected
  const pdcPayload: PdcPayload | null = useMemo(() => {
    if (!selectedAnalytics || !selectedData) return null;
    return generatePdcPayload(
      selectedAnalytics,
      selectedData.selectedDataResources,
      effectiveAnalyticsQueryParams,
      selectedData.apiParams,
      selectedData.uploadResourceParams,
      activeProcessSessionId,
      selectedData.serviceChainResourceParams,
      selectedData.resourceParams
    );
  }, [selectedAnalytics, selectedData, effectiveAnalyticsQueryParams, activeProcessSessionId]);

  // Resolve result URL when we have analytics and data selected
  const resultUrlInfo: ResultUrlInfo | null = useMemo(() => {
    if (!selectedAnalytics || !selectedData) return null;
    return resolveResultUrl(
      selectedAnalytics,
      selectedData.selectedDataResources,
      selectedData.apiParams,
      selectedData.uploadResourceParams,
      activeProcessSessionId,
      pdcConfig?.fallback_result_url || undefined,
      pdcConfig?.fallback_result_authorization || undefined,
      selectedData.resourceParams,
      placeholderValues,
    );
  }, [selectedAnalytics, selectedData, activeProcessSessionId, pdcConfig, placeholderValues]);

  const handleRestart = () => {
    resetSession();
    clearPersistedOrgFlow(organization.slug);
    setPersistedFlow(null);
    setProcessingFailed(false);
    setForcedResultData(null);
    setForcedResultNotice(null);
    goToStep(showConfigPage ? 0 : getStepIndex("Select Type"));
    setSelectedAnalytics(null);
    setAnalyticsQueryParams({});
    setSelectedData(null);
  };

  const handleContinueWithDummyResult = useCallback((error: unknown) => {
    const dummyData = buildDummySkillResult(error, organization.name);
    setProcessingFailed(false);
    setForcedResultData(dummyData);
    setForcedResultNotice(
      "Dummy data is displayed because PDC execution failed. This is sample fallback data for testing only."
    );
    goToStep(getStepIndex("Results"));
  }, [organization.name, getStepIndex, goToStep]);

  const currentStepName = steps[currentStep];

  useEffect(() => {
    if (currentStepName !== "Select Type") return;
    void clearBrowserDocuments();
  }, [currentStepName, clearBrowserDocuments]);

  // Preload the RAG model as soon as Processing step begins so it's ready by Results
  useEffect(() => {
    if (currentStepName === "Processing") {
      rag.preloadModel();
    }
  }, [currentStepName]); // eslint-disable-line react-hooks/exhaustive-deps

  // PDC config for processing
  const pdcConfigForProcessing = useMemo(() => (
    pdcConfig ? {
      organizationId: pdcConfig.organization_id,
      orgExecutionToken,
    } : { organizationId: null, orgExecutionToken }
  ), [pdcConfig, orgExecutionToken]);

  useEffect(() => {
    const existing = readPersistedOrgFlow(organization.slug);
    if (!existing || existing.sessionId !== activeProcessSessionId) return;
    setPersistedFlow(existing);
    setForcedResultData(existing.forcedResultData ?? null);
    setForcedResultNotice(existing.forcedResultNotice ?? null);
    goToStep(getStepIndex(existing.step === "processing" ? "Processing" : "Results"));
  }, [organization.slug, activeProcessSessionId, getStepIndex, goToStep]);

  useEffect(() => {
    const storageKey = getOrgFlowStorageKey(organization.slug);
    const onStorage = (event: StorageEvent) => {
      if (event.key !== storageKey) return;

      const latest = readPersistedOrgFlow(organization.slug);
      if (!latest || latest.sessionId !== activeProcessSessionId) return;

      setPersistedFlow(latest);
      setForcedResultData(latest.forcedResultData ?? null);
      setForcedResultNotice(latest.forcedResultNotice ?? null);
      goToStep(getStepIndex(latest.step === "processing" ? "Processing" : "Results"));
    };

    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [organization.slug, activeProcessSessionId, getStepIndex, goToStep]);

  useEffect(() => {
    if (currentStepName !== "Processing" && currentStepName !== "Results") {
      return;
    }
    if (currentStepName === "Processing" && processingFailed) {
      return;
    }

    const flowToPersist: PersistedOrgFlowState | null =
      currentStepName === "Processing" && pdcPayload
        ? {
            step: "processing",
            sessionId: activeProcessSessionId,
            analyticsType: analyticsDisplayName || persistedFlow?.analyticsType || "Analytics",
            analyticsTargetId: analyticsTargetId ?? persistedFlow?.analyticsTargetId ?? null,
            pdcPayload,
            resultUrlInfo,
            llmPromptContext,
            forcedResultData: null,
            forcedResultNotice: null,
            updatedAt: 0,
          }
        : currentStepName === "Results"
          ? {
              step: "results",
              sessionId: activeProcessSessionId,
              analyticsType: analyticsDisplayName || persistedFlow?.analyticsType || "Analytics",
              analyticsTargetId: analyticsTargetId ?? persistedFlow?.analyticsTargetId ?? null,
              pdcPayload: pdcPayload ?? persistedFlow?.pdcPayload ?? null,
              resultUrlInfo: resultUrlInfo ?? persistedFlow?.resultUrlInfo ?? null,
              llmPromptContext: llmPromptContext ?? persistedFlow?.llmPromptContext ?? null,
              forcedResultData: forcedResultData ?? persistedFlow?.forcedResultData ?? null,
              forcedResultNotice: forcedResultNotice ?? persistedFlow?.forcedResultNotice ?? null,
              updatedAt: 0,
            }
          : null;

    if (!flowToPersist) return;

    const existing = readPersistedOrgFlow(organization.slug);
    const isSameAsExisting =
      existing?.step === flowToPersist.step &&
      existing?.sessionId === flowToPersist.sessionId &&
      existing?.analyticsType === flowToPersist.analyticsType &&
      (existing?.analyticsTargetId ?? null) === (flowToPersist.analyticsTargetId ?? null) &&
      JSON.stringify(existing?.pdcPayload ?? null) === JSON.stringify(flowToPersist.pdcPayload ?? null) &&
      JSON.stringify(existing?.resultUrlInfo ?? null) === JSON.stringify(flowToPersist.resultUrlInfo ?? null) &&
      (existing?.llmPromptContext ?? null) === (flowToPersist.llmPromptContext ?? null) &&
      JSON.stringify(existing?.forcedResultData ?? null) === JSON.stringify(flowToPersist.forcedResultData ?? null) &&
      (existing?.forcedResultNotice ?? null) === (flowToPersist.forcedResultNotice ?? null);

    if (isSameAsExisting) {
      if (!persistedFlow) {
        setPersistedFlow(existing);
      }
      return;
    }

    const flowWithTimestamp: PersistedOrgFlowState = {
      ...flowToPersist,
      updatedAt: Date.now(),
    };

    writePersistedOrgFlow(organization.slug, flowWithTimestamp);
    setPersistedFlow(flowWithTimestamp);
  }, [
    organization.slug,
    activeProcessSessionId,
    analyticsDisplayName,
    analyticsTargetId,
    pdcPayload,
    resultUrlInfo,
    persistedFlow?.analyticsType,
    persistedFlow?.analyticsTargetId,
    persistedFlow?.pdcPayload,
    persistedFlow?.resultUrlInfo,
    persistedFlow?.llmPromptContext,
    persistedFlow?.forcedResultData,
    persistedFlow?.forcedResultNotice,
    persistedFlow,
    currentStepName,
    processingFailed,
    llmPromptContext,
    forcedResultData,
    forcedResultNotice,
  ]);

  const activeAnalyticsType = analyticsDisplayName || persistedFlow?.analyticsType || "";
  const activePdcPayload = pdcPayload ?? persistedFlow?.pdcPayload ?? null;
  const activeResultUrlInfo = resultUrlInfo ?? persistedFlow?.resultUrlInfo ?? null;
  const activeLlmPromptContext = llmPromptContext ?? persistedFlow?.llmPromptContext ?? null;
  const activeForcedResultData = forcedResultData ?? persistedFlow?.forcedResultData ?? null;
  const activeForcedResultNotice = forcedResultNotice ?? persistedFlow?.forcedResultNotice ?? null;
  const activeAnalyticsTargetId = analyticsTargetId
    ?? persistedFlow?.analyticsTargetId
    ?? inferAnalyticsTargetIdFromPayload(activePdcPayload, softwareResources, serviceChains);
  const activeSelectedAnalytics = useMemo<AnalyticsOption | null>(() => {
    if (selectedAnalytics) return selectedAnalytics;
    if (!activeAnalyticsTargetId) return null;
    if (activeAnalyticsTargetId.startsWith("software:")) {
      const softwareId = activeAnalyticsTargetId.slice("software:".length);
      const software = softwareResources.find((item) => item.id === softwareId);
      return software ? { type: "software", data: software } : null;
    }
    if (activeAnalyticsTargetId.startsWith("serviceChain:")) {
      const serviceChainId = activeAnalyticsTargetId.slice("serviceChain:".length);
      const chain = serviceChains.find((item) => item.id === serviceChainId);
      return chain ? { type: "serviceChain", data: chain } : null;
    }
    return null;
  }, [activeAnalyticsTargetId, selectedAnalytics, serviceChains, softwareResources]);
  const isVerticalProgress = processingPageSettings?.stepProgressLayout === "vertical_right";
  const effectiveVerticalTopText = verticalStepBarTopText.trim() || organization.name;
  const verticalRailGap = "1.25rem";
  const stepTransitionClass = isVerticalProgress
    ? transitionDirection === "forward"
      ? "step-transition-vertical-forward"
      : "step-transition-vertical-back"
    : transitionDirection === "forward"
      ? "step-transition-horizontal-forward"
      : "step-transition-horizontal-back";

  return (
    <div className="min-h-screen bg-background relative">
      {/* Background Glow */}
      <div className="absolute top-0 left-1/2 -translate-x-1/2 w-[800px] h-[600px] opacity-30 pointer-events-none">
        <div className="absolute inset-0" style={{ background: "var(--gradient-glow)" }} />
      </div>

      <div className="relative z-10 container mx-auto px-4 py-5 max-w-[90vw]">
        {/* Header with User Menu */}
        <header className="text-center mb-4 relative min-h-[120px] py-2 flex flex-col justify-center">
          {isAuthenticated && (
            <div className="absolute top-0 right-0">
              <UserMenu />
            </div>
          )}

          <div className="inline-flex items-center gap-2 px-3 py-1.5 rounded-full bg-primary/10 border border-primary/20 mb-2 mx-auto">
            <Sparkles className="w-4 h-4 text-primary" />
            <span className="text-[13px] text-primary font-medium">{organization.name}</span>
          </div>
          <h1 className="text-[1.75rem] md:text-[2.2rem] font-bold mb-1 leading-tight">
            Transform Your Data Into{" "}
            <span className="gradient-text">Insights</span>
          </h1>
          <p className="text-sm md:text-[15px] text-muted-foreground max-w-2xl mx-auto leading-snug">
            Upload your data, select your analysis type, and let our platform
            generate actionable insights in minutes
          </p>
        </header>

        {!isVerticalProgress && (
          <div className="text-center mb-6 min-h-[1.25rem]">
            <p
              className="text-sm text-muted-foreground"
              aria-live="polite"
            >
              Selected analytics:{" "}
              <span className={selectedAnalytics ? "font-medium text-foreground" : ""}>{selectedAnalytics ? analyticsDisplayName : "None selected yet. Choose an option below."}</span>
            </p>
          </div>
        )}

        {isVerticalProgress ? (
          <div className="lg:hidden">
            <StepIndicator steps={steps} currentStep={currentStep} />
          </div>
        ) : (
          <StepIndicator steps={steps} currentStep={currentStep} />
        )}
        <div className={isVerticalProgress ? "grid grid-cols-1 lg:grid-cols-[max-content_minmax(0,1fr)] gap-6 items-start" : ""}>
          {isVerticalProgress ? (
            <aside className="hidden lg:block self-start sticky w-max max-w-[320px]" style={{ top: verticalRailGap }}>
              <div
                className="relative pr-4"
                style={{
                  height: `calc(100dvh - 120px - (2 * ${verticalRailGap}))`,
                  minHeight: "240px",
                  overflowY: "auto",
                }}
              >
                <div className="absolute right-0 top-0 w-px bg-border/60" style={{ bottom: verticalRailGap }} />
                <StepIndicator
                  steps={steps}
                  currentStep={currentStep}
                  orientation="vertical"
                  verticalTopText={effectiveVerticalTopText}
                />
              </div>
            </aside>
          ) : null}
          <main
            key={`${currentStep}-${isVerticalProgress ? "vertical" : "horizontal"}`}
            className={`glass-card p-8 text-sm leading-relaxed ${stepTransitionClass}`}
          >
          {currentStepName === "Config" && (
            <DataspaceConfigPage onNext={() => goToStep(getStepIndex("Select Type"))} />
          )}
          {currentStepName === "Select Type" && (
            <AnalyticsSelection
              selected={selectedAnalytics}
              onSelect={handleAnalyticsSelect}
              onNext={() => goToStep(getStepIndex("Choose Data"))}
              queryParams={analyticsQueryParams}
              onQueryParamChange={setAnalyticsQueryParams}
              softwareResources={softwareResources}
              serviceChains={serviceChains}
              isDebugMode={isDebugMode}
              credentialPlugins={credentialPlugins}
              placeholderValues={placeholderValues}
            />
          )}
          {currentStepName === "Choose Data" && (
            <DataSelection
              onNext={handleDataSelect}
              onBack={() => goToStep(getStepIndex("Select Type"))}
              dataResources={dataResources}
              selectedAnalytics={selectedAnalytics}
              isDebugMode={isDebugMode}
              dataSelectionSettings={dataSelectionSettings}
              placeholderValues={placeholderValues}
              onExtractedContent={(text) => {
                rag.indexData(text, "document");
                setSessionDocText(text);
                if (ragDocKeyRef.current) saveRagDocToStorage(ragDocKeyRef.current, text);
              }}
            />
          )}
          {currentStepName === "Validation" && selectedData && selectedAnalytics && (
            <HumanValidationPage
              selectedData={selectedData}
              selectedAnalytics={selectedAnalytics}
              analyticsQueryParams={effectiveAnalyticsQueryParams}
              sessionId={activeProcessSessionId}
              pdcUrl={pdcConfig?.pdc_url}
              placeholderValues={placeholderValues}
              onApprove={handleValidationApprove}
              onReject={handleValidationReject}
            />
          )}
          {currentStepName === "Processing" && activeAnalyticsType && activePdcPayload && (
            <ProcessingView
              analyticsType={activeAnalyticsType}
              pdcPayload={activePdcPayload}
              pdcConfig={pdcConfigForProcessing}
              resultUrlInfo={activeResultUrlInfo}
              onComplete={handleProcessingComplete}
              onError={handleProcessingError}
              onBack={handleProcessingBack}
              allowContinueOnPdcError={allowContinueOnPdcError}
              onContinueWithDummyResult={handleContinueWithDummyResult}
              pendingWaitSeconds={processingPageSettings?.pendingWaitSeconds}
            />
          )}
          {currentStepName === "Results" && activeAnalyticsType && (
            <ResultsView
              analyticsType={activeAnalyticsType}
              onRestart={handleRestart}
              resultUrlInfo={activeResultUrlInfo}
              exportApiConfigs={pdcConfig?.export_api_configs}
              oidcClients={pdcConfig?.oidc_clients}
              forcedResultData={activeForcedResultData ?? undefined}
              forcedResultNotice={activeForcedResultNotice}
              organizationId={organization.id}
              orgExecutionToken={orgExecutionToken}
              llmPromptContext={activeLlmPromptContext}
              selectedAnalytics={activeSelectedAnalytics}
              selectedDataResources={selectedData?.selectedDataResources || []}
              selectedAnalyticsTargetId={activeAnalyticsTargetId}
              customVisualizations={customVisualizations}
              showDebugApiExportConfig={isDebugMode}
              rag={rag}
              docText={sessionDocText}
              processSessionId={activeProcessSessionId}
              uploadConfig={chatUploadConfig}
            />
          )}
          </main>
        </div>

        {/* Footer */}
        <footer className="text-center mt-8 text-sm text-muted-foreground">
          <p>Built with modern analytics technology</p>
        </footer>
      </div>
    </div>
  );
};

const OrgGateway = () => {
  const { slug } = useParams<{ slug: string }>();
  const navigate = useNavigate();
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [organization, setOrganization] = useState<Organization | null>(null);
  const [pdcConfig, setPdcConfig] = useState<PdcConfig | null>(null);
  const [orgExecutionToken, setOrgExecutionToken] = useState<string | null>(null);
  const [softwareResources, setSoftwareResources] = useState<SoftwareResource[]>([]);
  const [dataResources, setDataResources] = useState<DataResource[]>([]);
  const [serviceChains, setServiceChains] = useState<ServiceChain[]>([]);
  const [customVisualizations, setCustomVisualizations] = useState<CustomVisualizationConfig[]>([]);
  const [credentialPlugins, setCredentialPlugins] = useState<CredentialPluginConfig[]>([]);
  const [dataSelectionSettings, setDataSelectionSettings] = useState<DataSelectionSettings | null>(null);
  const [processingPageSettings, setProcessingPageSettings] = useState<ProcessingPageSettings | null>(null);
  const [placeholderValues, setPlaceholderValues] = useState<Record<string, string>>({});
  const [verticalStepBarTopText, setVerticalStepBarTopText] = useState("");
  const [allowContinueOnPdcError, setAllowContinueOnPdcError] = useState(false);
  const themeCleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    return () => {
      themeCleanupRef.current?.();
      themeCleanupRef.current = null;
    };
  }, []);

  useEffect(() => {
    let mounted = true;

    const fetchOrgData = async () => {
      if (isEmbeddedFrame()) {
        setError("Embedded access is only supported through /embed with a valid embed token.");
        setIsLoading(false);
        return;
      }

      if (!slug) {
        setError("Organization not specified");
        setIsLoading(false);
        return;
      }

      try {
        setIsLoading(true);
        setError(null);
        setOrganization(null);
        setPdcConfig(null);
        setOrgExecutionToken(null);
        setSoftwareResources([]);
        setDataResources([]);
        setServiceChains([]);
        setCustomVisualizations([]);
        setDataSelectionSettings(null);
        setProcessingPageSettings(null);
        setPlaceholderValues({});
        setVerticalStepBarTopText("");
        setAllowContinueOnPdcError(false);

        themeCleanupRef.current?.();
        themeCleanupRef.current = null;

        // Fetch organization
        const { data: orgData, error: orgError } = await supabase
          .from("organizations")
          .select("id, name, slug")
          .eq("slug", slug.toLowerCase())
          .eq("is_active", true)
          .maybeSingle();

        if (orgError) throw orgError;

        if (!orgData) {
          setError("Organization not found");
          setIsLoading(false);
          return;
        }

        // settings is not publicly readable (it holds embed tokens); the theme
        // comes from a function that returns only settings.visualization.
        const { data: publicVisualization, error: visualizationError } = await (
          supabase as unknown as {
            rpc: (
              fn: string,
              args: Record<string, unknown>,
            ) => Promise<{ data: unknown; error: { message: string } | null }>;
          }
        ).rpc("get_public_org_visualization", { org_slug: orgData.slug });
        if (visualizationError) {
          console.warn("Failed to load organization theme settings:", visualizationError.message);
        }

        const themeCleanup = await applyOrganizationVisualizationSettings(
          getVisualizationSettingsFromOrgSettings({ visualization: publicVisualization })
        );

        if (!mounted) {
          themeCleanup();
          return;
        }

        themeCleanupRef.current = themeCleanup;
        setOrganization(orgData);

        try {
          const resolvedPlaceholderValues = await resolveOrganizationPlaceholders(orgData.id);
          if (!mounted) return;
          setPlaceholderValues(resolvedPlaceholderValues);
        } catch (placeholderError) {
          // Keep the gateway usable when an optional custom generator fails.
          console.error("Error resolving organization placeholders:", placeholderError);
        }

        // Issue short-lived org execution token for public gateway processing.
        const { data: tokenData, error: tokenError } = await supabase.functions.invoke("pdc-auth", {
          body: {
            action: "issue_public",
            org_slug: orgData.slug,
            ttl_seconds: 3600,
          },
        });

        if (tokenError || !tokenData?.ok || !tokenData?.token) {
          const reason = tokenData?.error || tokenError?.message || "Failed to initialize processing token";
          throw new Error(`Gateway initialization failed: ${reason}`);
        }
        setOrgExecutionToken(tokenData.token as string);

        const gatewayFeatures = isRecord(tokenData.gateway_features)
          ? tokenData.gateway_features
          : {};
        const resultPageExportConfigs = getResultPageExportApiConfigs(gatewayFeatures);
        const resultPageCustomVisualizations = getResultPageCustomVisualizations(gatewayFeatures);
        const dataSelectionConfig = getDataSelectionSettings(gatewayFeatures);
        const processingPageConfig = getProcessingPageSettings(gatewayFeatures);
        const credPlugins = getCredentialPlugins(gatewayFeatures);
        setCustomVisualizations(resultPageCustomVisualizations);
        setCredentialPlugins(credPlugins);
        setDataSelectionSettings(dataSelectionConfig);
        setProcessingPageSettings(processingPageConfig);
        setVerticalStepBarTopText(processingPageConfig?.verticalStepBarTopText ?? "");
        setAllowContinueOnPdcError(Boolean(gatewayFeatures.allowContinueOnPdcError));

        // Fetch PDC config for this organization
        const { data: pdcData } = await supabase
          .from("dataspace_configs")
          .select("*")
          .eq("organization_id", orgData.id)
          .eq("is_active", true)
          .maybeSingle();

        if (pdcData) {
          const legacyExportConfigs = Array.isArray(pdcData.export_api_configs)
            ? (pdcData.export_api_configs as unknown as ExportApiConfig[])
            : [];
          const hasResultPageExportConfigs = Array.isArray((isRecord(gatewayFeatures.resultPage) ? gatewayFeatures.resultPage : {}).exportApiConfigs);
          const exportConfigs = hasResultPageExportConfigs ? resultPageExportConfigs : legacyExportConfigs;
          setPdcConfig({
            id: pdcData.id,
            name: pdcData.name,
            pdc_url: pdcData.pdc_url,
            bearer_token_secret_name: pdcData.bearer_token_secret_name,
            fallback_result_url: pdcData.fallback_result_url,
            fallback_result_authorization: credentialRef('configs', pdcData.id, 'fallback_result', (pdcData as unknown as { fallback_result_authorization?: string }).fallback_result_authorization),
            is_active: pdcData.is_active ?? true,
            organization_id: pdcData.organization_id,
            export_api_configs: exportConfigs,
          });
        }

        // Fetch visible resources for this organization
        const { data: resourcesData } = await supabase
          .from("dataspace_params")
          .select("*")
          .eq("organization_id", orgData.id)
          .eq("is_visible", true);

        if (resourcesData) {
          const software: SoftwareResource[] = resourcesData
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

          const data: DataResource[] = resourcesData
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

          setSoftwareResources(software);
          setDataResources(data);
        }

        // Fetch visible service chains for this organization
        const { data: chainsData } = await supabase
          .from("service_chains")
          .select("*")
          .eq("organization_id", orgData.id)
          .eq("is_visible", true);

        if (chainsData) {
          const chains: ServiceChain[] = chainsData.map((c) => ({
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
            embedded_resources: parseEmbeddedResources(c.embedded_resources, c.id),
            result_url_source: (c.result_url_source as 'contract' | 'fallback' | 'custom') ?? 'contract',
            custom_result_url: c.custom_result_url ?? null,
            result_authorization: credentialRef('chains', c.id, 'result', c.result_authorization),
            result_query_params: (c.result_query_params as Array<{ paramName: string; paramValue: string }>) ?? [],
          }));
          setServiceChains(chains);
        }

        setIsLoading(false);
      } catch (err) {
        console.error("Error fetching organization data:", err);
        setError(err instanceof Error ? err.message : "Failed to load organization data");
        setIsLoading(false);
      }
    };

    void fetchOrgData();

    return () => {
      mounted = false;
    };
  }, [slug]);

  if (isLoading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-white text-slate-900">
        <div className="text-center">
          <Loader2 className="h-8 w-8 animate-spin text-slate-700 mx-auto mb-4" />
          <p className="text-slate-500">Loading gateway...</p>
        </div>
      </div>
    );
  }

  if (error || !organization) {
    return (
      <div className="min-h-screen bg-background flex items-center justify-center px-4">
        <Card className="max-w-md w-full">
          <CardHeader className="text-center">
            <div className="mx-auto mb-4 h-16 w-16 rounded-full bg-destructive/10 flex items-center justify-center">
              <AlertCircle className="h-8 w-8 text-destructive" />
            </div>
            <CardTitle className="text-2xl">Organization Not Found</CardTitle>
            <CardDescription>
              {error || `The organization "${slug}" could not be found or is not active.`}
            </CardDescription>
          </CardHeader>
          <CardContent className="text-center">
            <Button onClick={() => navigate("/")} variant="outline" className="gap-2">
              <ArrowLeft className="w-4 h-4" />
              Back to Home
            </Button>
          </CardContent>
        </Card>
      </div>
    );
  }

  // Check if organization has any configured resources
  const hasResources = softwareResources.length > 0 || dataResources.length > 0 || serviceChains.length > 0;

  if (!hasResources) {
    return (
      <div className="min-h-screen bg-background flex items-center justify-center px-4">
        <Card className="max-w-md w-full">
          <CardHeader className="text-center">
            <div className="mx-auto mb-4 h-16 w-16 rounded-full bg-primary/10 flex items-center justify-center">
              <Sparkles className="h-8 w-8 text-primary" />
            </div>
            <CardTitle className="text-2xl">{organization.name}</CardTitle>
            <CardDescription>
              This gateway is currently being configured. Please check back later.
            </CardDescription>
          </CardHeader>
          <CardContent className="text-center">
            <Button onClick={() => navigate("/")} variant="outline" className="gap-2">
              <ArrowLeft className="w-4 h-4" />
              Back to Home
            </Button>
          </CardContent>
        </Card>
      </div>
    );
  }

  return (
    <ProcessSessionProvider>
      <OrgGatewayContent
        organization={organization}
        pdcConfig={pdcConfig}
        orgExecutionToken={orgExecutionToken}
        softwareResources={softwareResources}
        dataResources={dataResources}
        serviceChains={serviceChains}
        customVisualizations={customVisualizations}
        dataSelectionSettings={dataSelectionSettings}
        processingPageSettings={processingPageSettings}
        verticalStepBarTopText={verticalStepBarTopText}
        allowContinueOnPdcError={allowContinueOnPdcError}
        credentialPlugins={credentialPlugins}
        placeholderValues={placeholderValues}
      />
    </ProcessSessionProvider>
  );
};

export default OrgGateway;
