import type {
  ExportProjectInput,
  ExportProjectResult,
  CreateProjectInput,
  ProjectErrorCode,
  ProjectSnapshot,
  SaveProjectInput,
} from '@application/project/project-repository';
import type { AuthErrorCode, LoginInput, SessionState } from '@application/auth/auth-session';
import type { AndroidInspectorErrorCode } from '@application/android-inspector/android-inspector';
import type { NodeCatalogErrorCode } from '@application/node-catalog/node-catalog';
import type {
  CloudProject,
  CloudProjectErrorCode,
  CloudProjectIndex,
  UpdateCloudProjectInput,
} from '@application/project/project-cloud';
import type {
  ProjectMergeSession,
  ProjectMergeSessionSummary,
  ResolveProjectMergeInput,
} from '@application/project/project-merge.types';
import type {
  ListEntitlementsInput,
  PrivateSharingErrorCode,
  PrivateSharingErrorDetails,
  RevokeEntitlementInput,
  SendInvitationInput,
  StartPrivateBuildInput,
} from '@application/private-sharing/private-sharing';
import type {
  PrivateStatus,
  Invitation,
  Paged,
  PrivateEntitlement,
} from '@domain/private-sharing/private-sharing';
import type { SyncProjectResult } from '@application/project/project-cloud';
import type { HostInfo } from '@application/system/host-gateway';
import type { NodeCatalogSnapshot } from '@domain/node-catalog/node-catalog';
import type { AndroidDevice, InspectorSnapshot } from '@domain/android-inspector/android-inspector';
import type {
  CompleteOnboardingInput,
  OnboardingErrorCode,
  OnboardingSnapshot,
  WorkspaceChoice,
} from '@application/onboarding/onboarding';
import type { PolicyManifest } from '@application/onboarding/policy-manifest';
import type {
  WorkflowValidationInput,
  WorkflowValidationOutput,
} from '@application/workflow-validation/workflow-validation';
import type {
  RuntimeCompilationInput,
  RuntimeCompilationResult,
  RuntimeControlSubmissionResult,
  RuntimeArtifactPreview,
  RuntimeDevice,
  RuntimeErrorCode,
  RuntimeNodeAttemptPage,
  RuntimeObservationEnvelope,
  RuntimeObservationStart,
  RuntimeRunErrorCode,
  RuntimeRunIntentResult,
  RuntimeRunLookupResult,
  RuntimeRunPreparationEvent,
  RuntimeRunAction,
  RuntimeStartRunInput,
  RuntimeStatus,
  RuntimeReportPage,
  RuntimeReportQuery,
  RuntimeUnavailableDevice,
} from '@application/runtime/runtime.types';

export interface HostError<TCode extends string = string> {
  code: TCode;
  details?: PrivateSharingErrorDetails;
  httpStatus?: number;
  message: string;
  projectSnapshot?: ProjectSnapshot;
  retryable: boolean;
  runtimeCode?: string;
  unavailableDevices?: RuntimeUnavailableDevice[];
  validation?: WorkflowValidationOutput;
}

export type HostResult<T, TCode extends string = string> =
  { ok: true; value: T } | { ok: false; error: HostError<TCode> };

export interface StudioHostApi {
  system: {
    getInfo(): Promise<HostInfo>;
    openExternal(url: string): Promise<boolean>;
    writeClipboardText(text: string): Promise<boolean>;
    quit(): Promise<void>;
  };
  onboarding: {
    getState(): Promise<HostResult<OnboardingSnapshot, OnboardingErrorCode>>;
    getPolicies(): Promise<HostResult<PolicyManifest, OnboardingErrorCode>>;
    chooseWorkspace(): Promise<HostResult<WorkspaceChoice | null, OnboardingErrorCode>>;
    complete(
      input: CompleteOnboardingInput,
    ): Promise<HostResult<OnboardingSnapshot, OnboardingErrorCode>>;
  };
  androidInspector: {
    listDevices(): Promise<HostResult<AndroidDevice[], AndroidInspectorErrorCode>>;
    capture(input: {
      deviceId: string;
    }): Promise<HostResult<InspectorSnapshot, AndroidInspectorErrorCode>>;
  };
  auth: {
    restore(): Promise<HostResult<SessionState, AuthErrorCode>>;
    login(input: LoginInput): Promise<HostResult<SessionState, AuthErrorCode>>;
    logout(): Promise<HostResult<SessionState, AuthErrorCode>>;
    onSessionChanged(listener: (session: SessionState) => void): () => void;
  };
  catalog: {
    load(runtimeVersion: string): Promise<HostResult<NodeCatalogSnapshot, NodeCatalogErrorCode>>;
    refresh(runtimeVersion: string): Promise<HostResult<NodeCatalogSnapshot, NodeCatalogErrorCode>>;
  };
  runtime: {
    getStatus(): Promise<HostResult<RuntimeStatus, RuntimeErrorCode>>;
    validate(
      input: WorkflowValidationInput,
    ): Promise<HostResult<WorkflowValidationOutput, RuntimeErrorCode>>;
    compile(
      input: RuntimeCompilationInput,
    ): Promise<HostResult<RuntimeCompilationResult, RuntimeErrorCode>>;
    startRun(
      input: RuntimeStartRunInput,
    ): Promise<HostResult<RuntimeRunIntentResult, RuntimeRunErrorCode>>;
    getActiveRun(): Promise<HostResult<RuntimeRunLookupResult, RuntimeRunErrorCode>>;
    getRun(runGroupId: string): Promise<HostResult<RuntimeRunLookupResult, RuntimeRunErrorCode>>;
    getRunReports(
      input: RuntimeReportQuery & { requestId: string },
    ): Promise<HostResult<RuntimeReportPage, RuntimeRunErrorCode>>;
    cancelRunReports(input: { requestId: string }): Promise<HostResult<void, RuntimeRunErrorCode>>;
    submitRunAction(input: {
      runGroupId: string;
      action: RuntimeRunAction;
    }): Promise<HostResult<RuntimeControlSubmissionResult, RuntimeRunErrorCode>>;
    checkRunControl(input: {
      runGroupId: string;
    }): Promise<HostResult<RuntimeControlSubmissionResult, RuntimeRunErrorCode>>;
    getNodeAttempts(input: {
      deviceExecutionId: string;
      afterSequence?: number;
      limit?: number;
    }): Promise<HostResult<RuntimeNodeAttemptPage, RuntimeRunErrorCode>>;
    getArtifactPreview(input: {
      requestId: string;
      artifactId: string;
    }): Promise<HostResult<RuntimeArtifactPreview, RuntimeRunErrorCode>>;
    cancelArtifactPreview(input: {
      requestId: string;
    }): Promise<HostResult<void, RuntimeRunErrorCode>>;
    observeRun(input: {
      runGroupId: string;
      afterCursor?: string;
    }): Promise<HostResult<RuntimeObservationStart, RuntimeRunErrorCode>>;
    selectObservedDevice(input: {
      observationId: string;
      deviceExecutionId: string;
    }): Promise<HostResult<void, RuntimeRunErrorCode>>;
    stopObserving(input: { observationId: string }): Promise<HostResult<void, RuntimeRunErrorCode>>;
    ackObservation(input: {
      observationId: string;
      version: number;
    }): Promise<HostResult<void, RuntimeRunErrorCode>>;
    listDevices(): Promise<HostResult<RuntimeDevice[], RuntimeErrorCode>>;
    refreshDevices(): Promise<HostResult<RuntimeDevice[], RuntimeErrorCode>>;
    shutdown(): Promise<HostResult<void, RuntimeErrorCode>>;
    onStatusChanged(listener: (status: RuntimeStatus) => void): () => void;
    onRunPreparationChanged(listener: (event: RuntimeRunPreparationEvent) => void): () => void;
    onObservationChanged(listener: (event: RuntimeObservationEnvelope) => void): () => void;
  };
  cloudProject: {
    archive(projectId: string): Promise<HostResult<CloudProject, CloudProjectErrorCode>>;
    getDetail(projectId: string): Promise<HostResult<CloudProject, CloudProjectErrorCode>>;
    load(): Promise<HostResult<CloudProjectIndex, CloudProjectErrorCode>>;
    open(projectId: string): Promise<HostResult<ProjectSnapshot, CloudProjectErrorCode>>;
    refresh(): Promise<HostResult<CloudProjectIndex, CloudProjectErrorCode>>;
    sync(localId: string): Promise<HostResult<SyncProjectResult, CloudProjectErrorCode>>;
    updateFromCloud(localId: string): Promise<HostResult<ProjectSnapshot, CloudProjectErrorCode>>;
    update(
      projectId: string,
      update: UpdateCloudProjectInput,
      localId?: string,
    ): Promise<HostResult<CloudProject, CloudProjectErrorCode>>;
    getActiveMerge(
      localId: string,
    ): Promise<HostResult<ProjectMergeSessionSummary | null, CloudProjectErrorCode>>;
    getMerge(sessionId: string): Promise<HostResult<ProjectMergeSession, CloudProjectErrorCode>>;
    resolveMerge(
      input: ResolveProjectMergeInput,
    ): Promise<HostResult<ProjectMergeSession, CloudProjectErrorCode>>;
    saveMergedLocally(
      sessionId: string,
    ): Promise<HostResult<ProjectMergeSession, CloudProjectErrorCode>>;
    syncMerged(sessionId: string): Promise<HostResult<ProjectMergeSession, CloudProjectErrorCode>>;
    cancelMerge(sessionId: string): Promise<HostResult<void, CloudProjectErrorCode>>;
  };
  privateSharing: {
    startBuild(
      input: StartPrivateBuildInput,
    ): Promise<HostResult<{ submissionId: string }, PrivateSharingErrorCode>>;
    getStatus(projectId: string): Promise<HostResult<PrivateStatus, PrivateSharingErrorCode>>;
    resolveProductId(
      projectId: string,
    ): Promise<HostResult<string | null, PrivateSharingErrorCode>>;
    sendInvitation(
      input: SendInvitationInput,
    ): Promise<HostResult<Invitation, PrivateSharingErrorCode>>;
    cancelInvitation(invitationId: string): Promise<HostResult<void, PrivateSharingErrorCode>>;
    listEntitlements(
      input: ListEntitlementsInput,
    ): Promise<HostResult<Paged<PrivateEntitlement>, PrivateSharingErrorCode>>;
    revokeEntitlement(
      input: RevokeEntitlementInput,
    ): Promise<HostResult<void, PrivateSharingErrorCode>>;
  };
  project: {
    create(input: CreateProjectInput): Promise<HostResult<ProjectSnapshot, ProjectErrorCode>>;
    exportProject(
      input: ExportProjectInput,
    ): Promise<HostResult<ExportProjectResult | null, ProjectErrorCode>>;
    importProject(): Promise<HostResult<ProjectSnapshot | null, ProjectErrorCode>>;
    list(): Promise<HostResult<ProjectSnapshot[], ProjectErrorCode>>;
    open(localId: string): Promise<HostResult<ProjectSnapshot, ProjectErrorCode>>;
    save(input: SaveProjectInput): Promise<HostResult<ProjectSnapshot, ProjectErrorCode>>;
  };
}
