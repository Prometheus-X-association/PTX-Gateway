import { useState, useCallback, useMemo, useEffect } from "react";
import { Sparkles, Construction, Loader2 } from "lucide-react";
import StepIndicator from "@/components/StepIndicator";
import AnalyticsSelection from "@/components/AnalyticsSelection";
import DataSelection from "@/components/DataSelection";
import ProcessingView from "@/components/ProcessingView";
import ResultsView from "@/components/ResultsView";
import DataspaceConfigPage from "@/components/DataspaceConfigPage";
import HumanValidationPage from "@/components/HumanValidationPage";
import { ProcessSessionProvider, useProcessSession } from "@/contexts/ProcessSessionContext";
import { resolveResultUrl, ResultUrlInfo } from "@/utils/resultUrlResolver";
import { generatePdcPayload, PdcPayload } from "@/utils/pdcPayloadGenerator";
import { useAuth } from "@/contexts/AuthContext";
import UserMenu from "@/components/UserMenu";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { useDataspaceConfig } from "@/hooks/useDataspaceConfig";
import { AnalyticsOption, DataResource } from "@/types/dataspace";
import { UploadConfig } from "@/components/DocumentUploadZone";
import GatewayHeader from "@/components/GatewayHeader";
import { resolveChatUploadConfig } from "@/utils/chatUploadConfig";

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
  serviceChainResourceParams?: Record<string, Record<string, string>>;
  processSessionId?: string;
}

const IndexContent = () => {
  const { user, isAuthenticated, isLoading: authLoading } = useAuth();
  
  // Debug mode from user session (per-user, not global)
  const isDebugMode = !!user?.isDebugMode;
  const showConfigPage = isDebugMode;
  const showHumanValidation = isDebugMode;
  
  const { sessionId, resetSession } = useProcessSession();

  // Fetch dataspace configuration from backend
  const { 
    pdcConfig, 
    softwareResources, 
    dataResources, 
    serviceChains,
    customVisualizations,
    dataSelectionSettings,
    processingPageSettings,
    placeholderValues,
    isLoading: configLoading, 
    error: configError 
  } = useDataspaceConfig(user?.organization?.id, {
    enabled: !authLoading,
  });

  // Check if backend has any configured data
  const hasBackendData = softwareResources.length > 0 || dataResources.length > 0 || serviceChains.length > 0;

  // Build dynamic steps based on config
  const steps = useMemo(() => {
    const baseSteps = ["Select Type", "Choose Data", "Processing", "Results"];
    let dynamicSteps = [...baseSteps];
    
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
  const [sessionDocText, setSessionDocText] = useState<string | null>(null);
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

  // Get display name for selected analytics
  const getAnalyticsDisplayName = (): string => {
    if (!selectedAnalytics) return "";
    if (selectedAnalytics.type === "software") {
      return selectedAnalytics.data.resource_name || "Analytics";
    }
    return selectedAnalytics.data.basis_information?.name || selectedAnalytics.data.catalog_id;
  };

  const handleAnalyticsSelect = (option: AnalyticsOption) => {
    // New process session starts when user picks software/service chain.
    resetSession();
    setSessionDocText(null);
    setSelectedAnalytics(option);
    // Reset query params when selection changes
    setAnalyticsQueryParams({});
  };

  const handleDataSelect = (data: SelectedDataType) => {
    setSelectedData(data);
    goToStep(getStepIndex(showHumanValidation ? "Validation" : "Processing"));
  };

  const handleValidationApprove = () => {
    goToStep(getStepIndex("Processing"));
  };

  const handleValidationReject = () => {
    goToStep(getStepIndex("Choose Data"));
  };

  const handleProcessingComplete = useCallback(() => {
    goToStep(getStepIndex("Results"));
  }, [getStepIndex, goToStep]);

  const handleProcessingError = useCallback((error: unknown) => {
    console.error("Processing error:", error);
    // Stay on processing page - error will be displayed there
  }, []);

  const handleProcessingBack = useCallback(() => {
    const processingIndex = getStepIndex("Processing");
    const previousIndex = Math.max(0, processingIndex - 1);
    goToStep(previousIndex);
  }, [getStepIndex, goToStep]);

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

  const llmPromptContext = useMemo(() => {
    if (!selectedAnalytics) return null;
    return selectedAnalytics.type === "software"
      ? (selectedAnalytics.data.llm_context ?? null)
      : (selectedAnalytics.data.llm_context ?? null);
  }, [selectedAnalytics]);

  const handleRestart = () => {
    goToStep(showConfigPage ? 0 : getStepIndex("Select Type"));
    setSelectedAnalytics(null);
    setAnalyticsQueryParams({});
    setSelectedData(null);
    setSessionDocText(null);
  };

  // Determine which component to render based on current step
  const getCurrentStepName = (): string => steps[currentStep];

  // Show loading state
  if (authLoading || configLoading) {
    return (
      <div className="min-h-screen bg-background flex items-center justify-center">
        <div className="text-center">
          <Loader2 className="h-8 w-8 animate-spin text-primary mx-auto mb-4" />
          <p className="text-muted-foreground">Loading...</p>
        </div>
      </div>
    );
  }

  // Show "under construction" notice if no backend data is configured
  // Only for non-debug users (non-logged-in or logged-in without debug mode)
  if (!hasBackendData && !isDebugMode) {
    return (
      <div className="min-h-screen bg-background relative">
        {/* Background Glow */}
        <div className="absolute top-0 left-1/2 -translate-x-1/2 w-[800px] h-[600px] opacity-30 pointer-events-none">
          <div className="absolute inset-0" style={{ background: "var(--gradient-glow)" }} />
        </div>

        <div className="relative z-10 container mx-auto px-4 py-8 max-w-5xl">
          {/* Header - Only show UserMenu for authenticated admins in debug mode */}
          <header className="text-center mb-12 relative">
            {isDebugMode && (
              <div className="absolute top-0 right-0">
                <UserMenu />
              </div>
            )}
            
            <div className="inline-flex items-center gap-2 px-4 py-2 rounded-full bg-primary/10 border border-primary/20 mb-6">
              <Sparkles className="w-4 h-4 text-primary" />
              <span className="text-sm text-primary font-medium">Data Analytics Platform</span>
            </div>
            <h1 className="text-4xl md:text-5xl font-bold mb-4">
              Transform Your Data Into{" "}
              <span className="gradient-text">Insights</span>
            </h1>
          </header>

          {/* Under Construction Notice */}
          <Card className="max-w-lg mx-auto glass-card">
            <CardHeader className="text-center">
              <div className="mx-auto mb-4 h-16 w-16 rounded-full bg-primary/10 flex items-center justify-center">
                <Construction className="h-8 w-8 text-primary" />
              </div>
              <CardTitle className="text-2xl">Dataspace Gateway Under Construction</CardTitle>
              <CardDescription className="text-base">
                The gateway is being configured. Please check back later.
              </CardDescription>
            </CardHeader>
            <CardContent className="text-center">
              <p className="text-sm text-muted-foreground">
                Administrators are setting up the data resources and analytics services.
                Once configured, you'll be able to access the full analytics platform here.
              </p>
            </CardContent>
          </Card>

          {/* Footer */}
          <footer className="text-center mt-8 text-sm text-muted-foreground">
            <p>Built with modern analytics technology</p>
          </footer>
        </div>
      </div>
    );
  }

  // PDC config for processing
  const pdcConfigForProcessing = useMemo(() => (
    pdcConfig ? {
      organizationId: pdcConfig.organization_id,
    } : { organizationId: null }
  ), [pdcConfig]);
  const isVerticalProgress = processingPageSettings?.stepProgressLayout === "vertical_right";
  const verticalStepBarTopText = (
    processingPageSettings?.verticalStepBarTopText ||
    user?.organization?.name ||
    ""
  ).trim();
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
          <GatewayHeader rightSlot={isDebugMode ? <UserMenu /> : undefined} />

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
                    verticalTopText={verticalStepBarTopText}
                  />
                </div>
              </aside>
            ) : null}
            <main
              key={`${currentStep}-${isVerticalProgress ? "vertical" : "horizontal"}`}
              className={`glass-card p-8 text-sm leading-relaxed ${stepTransitionClass}`}
            >
            {getCurrentStepName() === "Config" && (
              <DataspaceConfigPage onNext={() => goToStep(getStepIndex("Select Type"))} />
            )}
            {getCurrentStepName() === "Select Type" && (
              <AnalyticsSelection
                selected={selectedAnalytics}
                onSelect={handleAnalyticsSelect}
                onNext={() => goToStep(getStepIndex("Choose Data"))}
                queryParams={analyticsQueryParams}
                onQueryParamChange={setAnalyticsQueryParams}
                softwareResources={softwareResources}
                serviceChains={serviceChains}
                isDebugMode={isDebugMode}
                placeholderValues={placeholderValues}
              />
            )}
            {getCurrentStepName() === "Choose Data" && (
              <DataSelection
                onNext={handleDataSelect}
                onBack={() => goToStep(getStepIndex("Select Type"))}
                dataResources={dataResources}
                selectedAnalytics={selectedAnalytics}
                isDebugMode={isDebugMode}
                dataSelectionSettings={dataSelectionSettings}
                placeholderValues={placeholderValues}
                onExtractedContent={setSessionDocText}
              />
            )}
            {getCurrentStepName() === "Validation" && selectedData && selectedAnalytics && (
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
            {getCurrentStepName() === "Processing" && selectedAnalytics && pdcPayload && (
            <ProcessingView
              analyticsType={getAnalyticsDisplayName()}
              pdcPayload={pdcPayload}
              pdcConfig={pdcConfigForProcessing}
              resultUrlInfo={resultUrlInfo}
              onComplete={handleProcessingComplete}
              onError={handleProcessingError}
              onBack={handleProcessingBack}
              pendingWaitSeconds={processingPageSettings?.pendingWaitSeconds}
            />
          )}
            {getCurrentStepName() === "Results" && selectedAnalytics && (
              <ResultsView
                analyticsType={getAnalyticsDisplayName()}
                onRestart={handleRestart}
                resultUrlInfo={resultUrlInfo}
                exportApiConfigs={pdcConfig?.export_api_configs}
                organizationId={pdcConfig?.organization_id ?? null}
                llmPromptContext={llmPromptContext}
                selectedAnalytics={selectedAnalytics}
                selectedDataResources={selectedData?.selectedDataResources || []}
                customVisualizations={customVisualizations}
                showDebugApiExportConfig={isDebugMode}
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

const Index = () => {
  return (
    <ProcessSessionProvider>
      <IndexContent />
    </ProcessSessionProvider>
  );
};

export default Index;
