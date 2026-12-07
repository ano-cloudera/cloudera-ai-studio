'use client'

import { MouseEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { chartMetric } from '../lib/chartMetric'
import { answerSectionLabels } from '../lib/answerSectionLabels'
import { ProposedActions } from '../components/ProposedActions'
import { FigureCallout, singleFigure } from '../components/FigureCallout'
import { useSearchParams } from 'next/navigation'
import { BarChart3, ChevronDown, Lightbulb, Table2 } from 'lucide-react'
import { ContextAwareChatComposer } from '../components/chat/ContextAwareChatComposer'
import { DataNote } from '../components/DataNote'
import { rememberColumnLabels } from '../lib/businessPresentation'
import { ResponseFooter } from '../components/ResponseFooter'
import { StreamingProgress } from '../components/StreamingProgress'
import { appConfig } from '../config/appConfig'
import { downloadConversationPdf } from '../lib/chatPdfExport'
import { clarificationChoices, type ClarificationChoice } from '../lib/clarificationPrompts'
import { ContextModeBadge } from '../components/chat/ContextModeBadge'
import { RagSourcesList } from '../components/chat/RagSourcesList'
import { answerPresentation, hasGovernedEvidence } from '../lib/governedEvidence'
import { AnswerChart } from '../components/AnswerChart'
import { RouteMap, routeMapContext } from '../components/analysis/RouteMap'
import { detectRoutes } from '../lib/routes'
import { AnswerProse } from '../components/AnswerProse'
import { DataTable } from '../components/DataTable'
import { SingleRowEvidence } from '../components/SingleRowEvidence'
import { compactSingleRowEvidence } from '../lib/singleRowPresentation'
import { KpiCard } from '../components/KpiCard'
import {
  AssistantContent,
  ConversationInner,
  USER_BUBBLE_CLASS,
  USER_MESSAGE_ROW_CLASS,
} from '../components/ConversationInner'
import { EmptyStateLogo } from '../components/EmptyStateLogo'
import {
  abortInflightStream,
  inflightStreamSessionId,
  startInflightStream,
  clearFinishedStream,
  subscribeInflightStream,
} from '../lib/askDataInflightStream'
import { api } from '../lib/api'
import { mergeDataNotes, parseDataProvenance } from '../lib/dataProvenance'
import {
  createSessionId,
  readCurrentSessionId,
  writeCurrentSessionId,
  deleteSession,
  loadSessions,
  saveSession,
  sessionTitle,
  renameSession,
  toggleSessionPinned,
  type ChatSession,
  type ProcessSnapshot,
  type StoredMessage,
} from '../lib/chatSessions'
import { useModelSelection } from '../lib/modelSelection'
import { useChatLayout } from '../layout/AppShell'
import {
  DETAILED_PROGRESS_STEPS,
  mergeProgressStep,
  type ProgressTraceEntry,
} from '../lib/streamProgress'
import { AnalysisReportPanel } from '../components/AnalysisReportPanel'
import { AnalysisSplitHandle } from '../components/AnalysisSplitHandle'
import { useReportSplitPane } from '../lib/useReportSplitPane'
import { ReportArtifactCard } from '../components/ReportArtifactCard'
import {
  ChatAnalysisDetailsExpand,
  expandTableBlock,
} from '../components/chat/ChatAnalysisDetailsExpand'
import { CalculationNoteBlock } from '../components/chat/CalculationNoteBlock'
import { ComparisonSummary, comparisonKind } from '../components/analysis/ComparisonSummary'
import { isExecutiveAudience, noteForExecutive } from '../lib/audienceMode'
import { sourceHintMessage, suggestSourceHint } from '../lib/sourceHint'
import { computePresentationTier, shouldShowChatExpand } from '../lib/presentationTier'
import { mergePresentationTierConfig, tier1ShowNarrativeEnabled } from '../lib/presentationTierConfig'
import {
  canOpenAnalysisWorkspace,
  reportSectionTitle,
  reportSectionsFromMessages,
  responseQualifiesForReportPanel,
} from '../lib/reportDocument'
import { isRagResponse, ragCitationCount } from '../lib/ragReport'
import {
  consumePendingChatContext,
  knowledgeLibraryContext,
  structuredContextSource,
  uploadedFileContext,
  validateContextMix,
  type ChatContextSource,
  type ChatContextSourceType,
} from '../lib/chatContext'
import { attachmentContextBlocksSend, type ChatAttachmentStatus } from '../lib/chatAttachments'
import { RagSourcesDrawer } from '../components/chat/RagSourcesDrawer'
import { AskDataSemanticCatalogPanel } from '../components/ask/AskDataSemanticCatalogPanel'
import { SaveToKnowledgeModal } from '../components/knowledge/SaveToKnowledgeModal'
import type { ChatResponse, LibraryRecord, SuggestedQuestion } from '../types/api'
import { useHydrated } from '../lib/useHydrated'

const STARTER_QUESTION_COUNT = 3
/** Findings shown in the chat bubble of a big answer; the rest are in the analysis panel. */
const CHAT_TOP_INSIGHTS = 2
/** Above this many categories a chart in the chat is unreadable; the panel shows the table, the map and the full chart. */
const INLINE_CHART_MAX_ROWS = 15

export function AskDataPage() {
  const searchParams = useSearchParams()
  const { setChatSessionSidebar, setChatPageChrome } = useChatLayout()
  const { selection, select, loading: modelsLoading, loadedOnce: modelsLoadedOnce, error: modelError } =
    useModelSelection()
  const hydrated = useHydrated()
  const composerDisabled = hydrated && !selection && (modelsLoading || !modelsLoadedOnce)
  const [contextSources, setContextSources] = useState<ChatContextSource[]>([])
  const [libraryPickerOptions, setLibraryPickerOptions] = useState<LibraryRecord[]>([])
  const [input, setInput] = useState('')
  const [sessionId, setSessionId] = useState(createSessionId)
  const [messages, setMessages] = useState<StoredMessage[]>([])
  const [sessions, setSessions] = useState<ChatSession[]>([])
  const [loading, setLoading] = useState(false)
  const [progressStep, setProgressStep] = useState(0)
  const [technicalTrace, setTechnicalTrace] = useState<ProgressTraceEntry[]>([])
  const [error, setError] = useState('')
  const [starterQuestions, setStarterQuestions] = useState<SuggestedQuestion[]>([])
  const [starterQuestionsCaption, setStarterQuestionsCaption] = useState(appConfig.starterQuestionsCaption)
  const [downloadingPdf, setDownloadingPdf] = useState(false)
  const [pdfExportPreview, setPdfExportPreview] = useState(false)
  const [reportPanelOpen, setReportPanelOpen] = useState(false)
  const reportPanelOpenRef = useRef(false)
  reportPanelOpenRef.current = reportPanelOpen
  const [activeReportSectionId, setActiveReportSectionId] = useState<string | null>(null)
  const [pinnedReportIds, setPinnedReportIds] = useState<string[]>([])
  const end = useRef<HTMLDivElement>(null)
  const conversationExportRef = useRef<HTMLDivElement>(null)
  const progressLiveRef = useRef({ step: 0, trace: [] as ProgressTraceEntry[] })
  const turnInFlightRef = useRef(false)
  const composerRef = useRef<HTMLTextAreaElement>(null)

  const knowledgeAttached = contextSources.some(source => source.type === 'knowledge_library')
  const hasContextSources = contextSources.length > 0
  const sourceHint = suggestSourceHint(input, hasContextSources)
  const [ragSourcesResponse, setRagSourcesResponse] = useState<ChatResponse | null>(null)
  const [saveTarget, setSaveTarget] = useState<{ id: string; name: string } | null>(null)
  const [saveFlash, setSaveFlash] = useState<string | null>(null)

  const submitDisabledReason = useMemo(() => {
    const mix = validateContextMix(contextSources)
    if (mix) return mix
    if (attachmentContextBlocksSend(contextSources)) {
      const file = contextSources.find(s => s.type === 'uploaded_file')
      const st = file?.metadata?.status as string | undefined
      const chunks = file?.metadata?.chunk_count as number | undefined
      if (st === 'READY' && chunks != null && chunks <= 0) {
        return 'No searchable text in this file yet. Try another PDF or Save to Knowledge.'
      }
      return 'Wait until attached files finish processing.'
    }
    return null
  }, [contextSources])

  const attachmentPollIds = useMemo(
    () => contextSources.filter(s => s.type === 'uploaded_file').map(s => s.id).join(','),
    [contextSources],
  )

  useEffect(() => {
    if (!attachmentPollIds) return
    const fileIds = attachmentPollIds.split(',').filter(Boolean)
    let cancelled = false
    const tick = async () => {
      const updates = await Promise.all(
        fileIds.map(async id => {
          try {
            const { attachment } = await api.getChatAttachment(id)
            return { id, status: attachment.status, chunk_count: attachment.chunk_count }
          } catch {
            return null
          }
        }),
      )
      if (cancelled) return
      setContextSources(current =>
        current.map(source => {
          if (source.type !== 'uploaded_file') return source
          const hit = updates.find(u => u?.id === source.id)
          if (!hit) return source
          const prevStatus = source.metadata?.status
          if (prevStatus === hit.status && source.metadata?.chunk_count === hit.chunk_count) return source
          return {
            ...source,
            metadata: { ...source.metadata, status: hit.status, chunk_count: hit.chunk_count },
          }
        }),
      )
    }
    void tick()
    const timer = window.setInterval(() => void tick(), 2500)
    return () => {
      cancelled = true
      window.clearInterval(timer)
    }
  }, [attachmentPollIds])

  const [contextPickerOptions, setContextPickerOptions] = useState<
    import('../components/chat/ContextPicker').ContextPickerOption[]
  >([])

  useEffect(() => {
    api
      .listChatContextOptions({ limit: 100 })
      .then(response => {
        const opts: import('../components/chat/ContextPicker').ContextPickerOption[] = []
        for (const group of response.groups) {
          for (const item of group.options) {
            opts.push({
              group: group.label,
              subtitle: item.subtitle,
              source: structuredContextSource({
                type: item.type,
                id: item.id,
                name: item.name,
                metadata: item.metadata,
              }),
            })
          }
        }
        if (!opts.length) {
          setContextPickerOptions(
            libraryPickerOptions.map(lib => ({
              group: 'Knowledge',
              source: knowledgeLibraryContext(lib),
              subtitle: `${lib.document_count ?? 0} documents`,
            })),
          )
          return
        }
        setContextPickerOptions(opts)
      })
      .catch(() =>
        setContextPickerOptions(
          libraryPickerOptions.map(lib => ({
            group: 'Knowledge',
            source: knowledgeLibraryContext(lib),
            subtitle: `${lib.document_count ?? 0} documents`,
          })),
        ),
      )
  }, [libraryPickerOptions])

  // A question sent from another page (Home: ?ask=...) starts a new chat and is asked as soon as a model is selected.
  const pendingAskRef = useRef<string | null>(null)
  useEffect(() => {
    const asked = searchParams.get('ask')?.trim()
    if (asked && !inflightStreamSessionId()) {
      pendingAskRef.current = asked
      setSessions(loadSessions())
      try {
        window.history.replaceState(null, '', window.location.pathname)  // a reload does not ask it again
      } catch {
        // the question is still asked
      }
      return
    }
    // Back from another page: continue the session that was open, under its own id.
    const current = readCurrentSessionId()
    const open = current && !inflightStreamSessionId() ? loadSessions().find(s => s.id === current) : undefined
    if (open) {
      setSessionId(open.id)
      setMessages(open.messages)
    }
    setSessions(loadSessions())
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  useEffect(() => writeCurrentSessionId(sessionId), [sessionId])
  useEffect(() => {
    const asked = pendingAskRef.current
    if (!asked || !selection || loading || messages.length) return
    pendingAskRef.current = null
    submit(asked, 'starter_question')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selection, loading, messages.length])

  useEffect(() => {
    api
      .listLibrariesPaginated({ page: 1, page_size: 100 })
      .then(response => setLibraryPickerOptions(response.items))
      .catch(() => setLibraryPickerOptions([]))
  }, [])

  useEffect(() => {
    const pending = consumePendingChatContext()
    if (pending?.length) {
      setContextSources(pending)
      window.setTimeout(() => composerRef.current?.focus(), 0)
      return
    }
    const mode = searchParams.get('mode')
    const libraryId = searchParams.get('library_id')
    if (mode === 'rag' && libraryId) {
      const nameFromQuery = searchParams.get('library_name')
      if (nameFromQuery) {
        setContextSources([knowledgeLibraryContext({ id: libraryId, name: nameFromQuery })])
        window.setTimeout(() => composerRef.current?.focus(), 0)
        return
      }
      api
        .getLibrary(libraryId)
        .then(({ library }) => {
          setContextSources([knowledgeLibraryContext(library)])
          window.setTimeout(() => composerRef.current?.focus(), 0)
        })
        .catch(() => {
          setContextSources([knowledgeLibraryContext({ id: libraryId, name: 'Knowledge library' })])
        })
    }
  }, [searchParams])
  useEffect(() => { if (messages.length) { saveSession({ id: sessionId, title: sessionTitle(messages), updatedAt: Date.now(), messages, selection: selection || undefined }); setSessions(loadSessions()) } }, [messages, selection, sessionId])
  useEffect(() => { end.current?.scrollIntoView?.({ behavior: 'smooth' }) }, [messages, loading, progressStep])
  useEffect(() => {
    const inflightId = inflightStreamSessionId()
    if (inflightId) {
      setSessionId(inflightId)
      const sess = loadSessions().find(s => s.id === inflightId)
      if (sess) setMessages(sess.messages)
      setLoading(true)
    }
    return subscribeInflightStream(state => {
      setLoading(state.loading)
      setProgressStep(state.progressStep)
      setTechnicalTrace([...state.technicalTrace])
      if (state.error) setError(state.error)
      if (!state.loading) {
        turnInFlightRef.current = false
        const sess = state.sessionId ? loadSessions().find(s => s.id === state.sessionId) : undefined
        if (sess) {
          // Show the answer in its own session: loading its messages under the fresh id this page started with saved them
          // again as a second session (a duplicate in Recent after switching tabs and back).
          setSessionId(sess.id)
          setMessages(sess.messages)
          setSessions(loadSessions())
          clearFinishedStream()
        }
      }
    })
  }, [])
  useEffect(() => {
    api
      .askDataStarters()
      .then(response => {
        setStarterQuestionsCaption(response.caption || appConfig.starterQuestionsCaption)
        setStarterQuestions(response.questions.slice(0, STARTER_QUESTION_COUNT))
      })
      .catch(() => {
        setStarterQuestions([])
        setStarterQuestionsCaption(appConfig.starterQuestionsCaption)
      })
  }, [])

  useEffect(() => {
    api
      .askDataPresentationConfig()
      .then(response => {
        mergePresentationTierConfig(response.presentation)
      })
      .catch(() => undefined)
  }, [])

  const reportSections = useMemo(
    () => reportSectionsFromMessages(messages, { pinnedRequestIds: pinnedReportIds }),
    [messages, pinnedReportIds],
  )
  const activeReportSection = useMemo(() => {
    if (activeReportSectionId) {
      return reportSections.find(s => s.id === activeReportSectionId) ?? reportSections[reportSections.length - 1]
    }
    return reportSections[reportSections.length - 1]
  }, [reportSections, activeReportSectionId])

  const reportDocumentTitle = useMemo(() => {
    if (activeReportSection) return reportSectionTitle(activeReportSection.response)
    return appConfig.reportDocumentLabel
  }, [activeReportSection])

  const canUseReportPanel = appConfig.analysisReportPanel && reportSections.length > 0
  const panelActive = canUseReportPanel && reportPanelOpen

  const { containerRef, chatColumnRef, beginResize, moveResize, endResize, isDragging, chatStyle, paneStyle } =
    useReportSplitPane(canUseReportPanel)

  function submit(
    question = input,
    _source: 'send_button' | 'enter_key' | 'starter_question' | 'clarification' = 'send_button',
    contextOverride?: ChatContextSource[],
    shownAs?: string,
  ) {
    const value = question.trim()
    const activeContext = contextOverride ?? contextSources
    if (!value || loading || !selection || turnInFlightRef.current) return
    const mixError = validateContextMix(activeContext)
    if (mixError) {
      setError(mixError)
      turnInFlightRef.current = false
      return
    }
    turnInFlightRef.current = true
    const userMessage: StoredMessage = shownAs ? { role: 'user', content: shownAs, asked: value } : { role: 'user', content: value }
    const priorMessages = messages
    setMessages(current => [...current, userMessage])
    setInput('')
    setError('')
    setLoading(true)
    setProgressStep(0)
    setTechnicalTrace([])
    progressLiveRef.current = { step: 0, trace: [] }
    const streamTimeoutMs = Number(process.env.NEXT_PUBLIC_CHAT_STREAM_TIMEOUT_MS || 180_000)
    startInflightStream({
      sessionId,
      selection,
      question: value,
      userMessage,
      priorMessages,
      streamTimeoutMs,
      contextPayload: activeContext.length
        ? {
            context_sources: activeContext.map(source => ({
              type: source.type,
              id: source.id,
              name: source.name,
            })),
          }
        : { mode: 'ask_data' },
      onDone: response => {
        if (
          appConfig.analysisReportPanel &&
          response.status === 'SUCCESS' &&
          responseQualifiesForReportPanel(response)
        ) {
          // The answer shows a card; the panel opens only when the person clicks it. One that is already open follows the newest answer.
          if (reportPanelOpenRef.current) setActiveReportSectionId(response.request_id)
        }
      },
    })
  }

  function stopRequest() {
    abortInflightStream()
  }

  const newChat = useCallback(() => {
    setSessionId(createSessionId())
    setMessages([])
    setInput('')
    setError('')
    setReportPanelOpen(false)
    setActiveReportSectionId(null)
    setPinnedReportIds([])
  }, [])

  const openReportSection = useCallback((requestId: string) => {
    setPinnedReportIds(current => (current.includes(requestId) ? current : [...current, requestId]))
    setActiveReportSectionId(requestId)
    setReportPanelOpen(true)
  }, [])

  const openSession = useCallback(
    (session: ChatSession) => {
      setSessionId(session.id)
      setMessages(session.messages)
      setInput('')
      setReportPanelOpen(false)
      setActiveReportSectionId(null)
      setPinnedReportIds([])
      if (session.selection) select(session.selection)
    },
    [select],
  )

  const removeSession = useCallback(
    (event: MouseEvent, id: string) => {
      event.stopPropagation()
      deleteSession(id)
      void api.deleteChatSession(id).catch(() => undefined)
      setSessions(loadSessions())
      if (id === sessionId) newChat()
    },
    [sessionId, newChat],
  )

  const togglePinSession = useCallback((event: MouseEvent, id: string) => {
    event.stopPropagation()
    setSessions(toggleSessionPinned(id))
  }, [])

  const handleRenameSession = useCallback((id: string, title: string) => {
    setSessions(renameSession(id, title))
  }, [])

  useEffect(() => {
    setChatSessionSidebar({
      sessions,
      activeSessionId: sessionId,
      onNewChat: newChat,
      onOpenSession: openSession,
      onRemoveSession: removeSession,
      onTogglePinSession: togglePinSession,
      onRenameSession: handleRenameSession,
    })
    return () => setChatSessionSidebar(null)
  }, [
    sessions,
    sessionId,
    newChat,
    openSession,
    removeSession,
    togglePinSession,
    handleRenameSession,
    setChatSessionSidebar,
  ])

  const downloadPdf = useCallback(async (exported: StoredMessage[]) => {
    if (!exported.length || downloadingPdf) return
    const root = conversationExportRef.current
    setDownloadingPdf(true)
    setError('')
    setPdfExportPreview(true)
    await new Promise<void>(resolve => {
      requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
    })
    try {
      await downloadConversationPdf({
        title: sessionTitle(exported),
        messages: exported,
        appName: appConfig.headerTitle,
        chartRoot: root,
      })
    } catch (err) {
      console.error('conversation_pdf_export_failed', err)
      setError('Unable to generate PDF. Please try again.')
    } finally {
      setPdfExportPreview(false)
      setDownloadingPdf(false)
    }
  }, [downloadingPdf])

  const downloadChat = useCallback(() => downloadPdf(messages), [downloadPdf, messages])

  // One report on its own: the question that asked for it and its answer, not the whole conversation.
  const downloadReport = useCallback(
    (requestId: string | null) => {
      const index = requestId ? messages.findIndex(message => message.response?.request_id === requestId) : -1
      if (index < 0) return downloadChat()
      const asked = [...messages.slice(0, index)].reverse().find(message => message.role === 'user')
      return downloadPdf(asked ? [asked, messages[index]] : [messages[index]])
    },
    [messages, downloadPdf, downloadChat],
  )

  useEffect(() => {
    setChatPageChrome({
      showDownload: messages.length > 0,
      downloadingPdf,
      loading,
      minimalHeader: messages.length === 0 && !loading,
      onDownloadPdf: () => void downloadChat(),
    })
    return () => setChatPageChrome(null)
  }, [messages.length, downloadingPdf, loading, downloadChat, setChatPageChrome])

  const modelHint =
    !modelsLoadedOnce || modelsLoading || modelError || !selection
      ? !modelsLoadedOnce || modelsLoading
        ? 'Discovering configured models…'
        : modelError || 'No configured model is available. Open Settings or contact the operator.'
      : null

  useEffect(() => {
    if (reportSections.length === 0) setReportPanelOpen(false)
  }, [reportSections.length])

  return (
    <div
      ref={containerRef}
      data-split-dragging={isDragging ? 'true' : 'false'}
      className="flex h-full min-h-0 w-full flex-1 overflow-hidden pb-14 lg:pb-0"
    >
      <div
        ref={chatColumnRef}
        data-split-chat
        style={panelActive ? chatStyle : { flex: '1 1 0%', minWidth: 0, width: 'auto' }}
        className={`split-pane-chat flex h-full min-h-0 min-w-0 flex-col overflow-hidden ${
          panelActive ? '' : 'min-w-0 flex-1'
        }`}
      >
      <div
        role="log"
        aria-label="Conversation"
        className={`scrollbar-pane min-h-0 flex-1 overflow-y-scroll overscroll-contain py-4 ${messages.length || loading ? '' : 'flex'}`}
      >
        <ConversationInner className={messages.length || loading ? 'space-y-6' : 'flex flex-1 flex-col justify-center'}>
            {!messages.length && (
              <div className="mx-auto w-full max-w-xl text-center">
                <EmptyStateLogo />
                <h1 className="type-app-title mt-5 text-xl">{appConfig.emptyStateTitle}</h1>
                <p className="type-chat-body mt-2.5 text-slate-500">{appConfig.emptyStateDescription}</p>
                {starterQuestions.length > 0 && (
                  <div className="mt-7 text-left">
                    <p className="mb-2.5 text-sm font-medium text-cloudera-navy">
                      {starterQuestionsCaption}
                    </p>
                    <div className="grid gap-2 sm:grid-cols-3">
                    {starterQuestions.map(item => (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => submit(item.question, 'starter_question')}
                        disabled={!selection || loading}
                        className="rounded-xl border border-slate-200 bg-white p-3 text-left text-sm leading-5 text-slate-600 transition-colors hover:border-cloudera-orange/40 hover:bg-orange-50/40 disabled:opacity-50"
                      >
                        {item.question}
                      </button>
                    ))}
                    </div>
                  </div>
                )}
              </div>
            )}
            <div ref={conversationExportRef} className={messages.length ? 'space-y-6' : undefined}>
              {messages.map((message, index) =>
                message.role === 'user' ? (
                  <div key={index} className={USER_MESSAGE_ROW_CLASS}>
                    <div className={USER_BUBBLE_CLASS}>{message.content}</div>
                  </div>
                ) : (
                  <AssistantContent key={index}>
                    {message.response ? (
                      <StructuredAnswer
                        response={message.response}
                        processSnapshot={message.processSnapshot}
                        sessionId={sessionId}
                        expandForExport={pdfExportPreview}
                        onClarificationPick={choice => {
                          const nextContext = choice.contextSource
                            ? [
                                structuredContextSource({
                                  type: choice.contextSource.type as ChatContextSourceType,
                                  id: choice.contextSource.id,
                                  name: choice.contextSource.name,
                                }),
                              ]
                            : contextSources
                          // A metric or term picked to settle one question must not steer the next ones; only the model scope stays.
                          if (choice.contextSource?.type === 'semantic_model') {
                            setContextSources(nextContext)
                          }
                          // The pick answers the open question: the original question is sent again with the chosen metric,
                          // and the bubble only shows what was picked.
                          const priorMessage = [...messages].reverse().find(m => m.role === 'user')
                          const prior = priorMessage?.asked ?? priorMessage?.content
                          if (prior) void submit(prior, 'clarification', nextContext, choice.label)
                        }}
                        onFollowUp={index === messages.length - 1 ? question => void submit(question) : undefined}
                        clarificationDisabled={loading}
                        reportArtifact={
                          appConfig.analysisReportPanel &&
                          message.response.status === 'SUCCESS' &&
                          responseQualifiesForReportPanel(message.response)
                            ? {
                                title: reportSectionTitle(message.response),
                                active: activeReportSectionId === message.response.request_id,
                                onOpen: () => openReportSection(message.response!.request_id),
                              }
                            : undefined
                        }
                        onViewRagSources={() => setRagSourcesResponse(message.response ?? null)}
                        onDownloadPdf={
                          // Shown only when the answer has no Analysis Workspace (whose Export PDF saves it): a document answer, or an
                          // agent answer from the documents alone.
                          message.response && message.response.status === 'SUCCESS'
                            ? () => void downloadReport(message.response!.request_id)
                            : undefined
                        }
                        downloadingPdf={downloadingPdf}
                        onOpenWorkspace={
                          appConfig.analysisReportPanel &&
                          message.response &&
                          canOpenAnalysisWorkspace(message.response) &&
                          computePresentationTier(message.response) < 3 &&
                          !(isExecutiveAudience() && computePresentationTier(message.response) === 1)
                            ? () => openReportSection(message.response!.request_id)
                            : undefined
                        }
                      />
                    ) : (
                      <p className="type-chat-body text-slate-700">{message.content}</p>
                    )}
                  </AssistantContent>
                ),
              )}
            </div>
            {loading && (
              <StreamingProgress activeStepIndex={progressStep} technicalTrace={technicalTrace} />
            )}
            {error && (
              <AssistantContent>
                <div className="rounded-xl bg-rose-50 p-3 text-sm text-rose-700">{error}</div>
              </AssistantContent>
            )}
            <div ref={end} />
        </ConversationInner>
      </div>

      <div className="z-10 shrink-0 border-t border-slate-200/80 bg-cloudera-mist/95 pb-1 pt-3 backdrop-blur-[3px]">
        <ConversationInner>
          {saveFlash ? <p className="mb-2 text-xs font-semibold text-emerald-700">{saveFlash}</p> : null}
          {knowledgeAttached ? (
            <p className="mb-2 text-xs text-slate-600">
              Attached knowledge libraries scope answers to indexed documents. Remove chips to return to Ask Data.
            </p>
          ) : null}
          {!knowledgeAttached ? (
            <AskDataSemanticCatalogPanel onPickQuestion={text => submit(text, 'starter_question')} />
          ) : null}
          {sourceHint ? (
            <p className="mb-2 text-xs text-slate-600" role="note">
              {sourceHintMessage(sourceHint)}
            </p>
          ) : null}
          <ContextAwareChatComposer
            value={input}
            loading={loading}
            disabled={composerDisabled}
            modelHint={modelHint}
            contextSources={contextSources}
            contextOptions={contextPickerOptions}
            onContextChange={setContextSources}
            onChange={setInput}
            onSubmit={question => submit(question)}
            onStop={stopRequest}
            composerRef={composerRef}
            submitDisabledReason={submitDisabledReason}
            onSaveToKnowledge={(id, name) => setSaveTarget({ id, name })}
            onRetryAttachment={id => {
              void api.retryChatAttachment(id).then(({ attachment }) => {
                setContextSources(current =>
                  current.map(source =>
                    source.id === id
                      ? { ...source, metadata: { ...source.metadata, status: attachment.status } }
                      : source,
                  ),
                )
              })
            }}
            onUploadFiles={files => {
              void (async () => {
                try {
                  const result = await api.batchUploadChatAttachments(sessionId, files)
                  if (result.rejected.length && !result.accepted.length) {
                    const msg = result.rejected[0]?.message || 'This file type is not supported yet.'
                    setError(msg === 'Unsupported or unrecognized file type' ? 'This file type is not supported yet.' : msg)
                    return
                  }
                  setContextSources(current => {
                    const next = [...current]
                    for (const att of result.accepted) {
                      next.push(
                        uploadedFileContext({
                          id: att.id,
                          name: att.display_name || att.filename,
                        }),
                      )
                      const idx = next.length - 1
                      next[idx] = {
                        ...next[idx]!,
                        metadata: {
                          status: (att.status as ChatAttachmentStatus) || 'PROCESSING',
                        },
                      }
                    }
                    return next
                  })
                  if (result.rejected.length) {
                    setError(`${result.rejected.length} file(s) could not be uploaded.`)
                  }
                } catch (err) {
                  setError('Unable to upload files. Please try again.')
                }
              })()
            }}
          />
        </ConversationInner>
      </div>
      </div>

      {canUseReportPanel && (
        <>
          {panelActive ? (
            <AnalysisSplitHandle
              onResizeStart={beginResize}
              onResizeMove={moveResize}
              onResizeEnd={endResize}
            />
          ) : null}
          <div
            data-split-panel
            className={`split-pane-panel hidden h-full min-h-0 overflow-hidden lg:flex ${
              panelActive
                ? 'min-w-0 max-w-none flex-1 opacity-100'
                : 'max-w-0 flex-[0_0_0px] opacity-0 pointer-events-none'
            }`}
            style={panelActive ? paneStyle : { width: 0, flex: '0 0 0px', maxWidth: 0 }}
          >
            <div
              className={`split-pane-panel-inner split-pane-panel-content h-full w-full min-w-[420px] ${
                panelActive ? 'translate-x-0 opacity-100' : 'translate-x-4 opacity-0'
              }`}
            >
              <AnalysisReportPanel
                open
                onClose={() => setReportPanelOpen(false)}
                documentTitle={reportDocumentTitle}
                userQuestion={activeReportSection?.userQuestion ?? ''}
                sections={reportSections}
                activeSectionId={activeReportSectionId}
                onExportPdf={() => void downloadReport(activeReportSectionId)}
                exportingPdf={downloadingPdf}
                onAsk={question => void submit(question)}
              />
            </div>
          </div>
        </>
      )}
      {appConfig.analysisReportPanel && reportPanelOpen && reportSections.length > 0 && (
        <div className="fixed inset-x-0 bottom-14 z-30 max-h-[70vh] px-3 lg:hidden">
          <AnalysisReportPanel
            open={reportPanelOpen}
            onClose={() => setReportPanelOpen(false)}
            documentTitle={reportDocumentTitle}
            userQuestion={activeReportSection?.userQuestion ?? ''}
            sections={reportSections}
            activeSectionId={activeReportSectionId}
            onExportPdf={() => void downloadReport(activeReportSectionId)}
            exportingPdf={downloadingPdf}
            onAsk={question => void submit(question)}
          />
        </div>
      )}
      <RagSourcesDrawer
        open={Boolean(ragSourcesResponse)}
        response={ragSourcesResponse}
        onClose={() => setRagSourcesResponse(null)}
      />
      <SaveToKnowledgeModal
        open={Boolean(saveTarget)}
        attachmentId={saveTarget?.id ?? ''}
        attachmentName={saveTarget?.name ?? ''}
        onClose={() => setSaveTarget(null)}
        onSaved={message => {
          setSaveFlash(message)
          window.setTimeout(() => setSaveFlash(null), 4000)
        }}
      />
    </div>
  )
}

function StructuredAnswer({
  response,
  processSnapshot,
  sessionId,
  expandForExport = false,
  onClarificationPick,
  onFollowUp,
  onViewRagSources,
  clarificationDisabled = false,
  reportArtifact,
  onOpenWorkspace,
  onDownloadPdf,
  downloadingPdf = false,
}: {
  response: ChatResponse
  processSnapshot?: ProcessSnapshot
  sessionId?: string
  expandForExport?: boolean
  onClarificationPick?: (choice: ClarificationChoice) => void
  /** Asks one of the suggested next questions; only passed for the latest answer. */
  onFollowUp?: (question: string) => void
  onViewRagSources?: () => void
  clarificationDisabled?: boolean
  reportArtifact?: { title: string; active: boolean; onOpen: () => void }
  onOpenWorkspace?: () => void
  /** Saves this answer alone as a PDF (the question, the answer with its tables, and the sources with their pages). */
  onDownloadPdf?: () => void
  downloadingPdf?: boolean
}) {
  rememberColumnLabels(response.data.column_labels)
  const presentation = answerPresentation(response)
  const presentationTier = computePresentationTier(response)
  const chatInlineEvidence = presentationTier === 1 || presentationTier === 2
  const figure = singleFigure(response)
  const missingGovernedEvidence = response.status === 'SUCCESS' && response.strategy === 'governed' && !hasGovernedEvidence(response)
  const kpiField = response.chart_spec?.type === 'kpi' ? response.chart_spec.y || response.data.columns[0] : null
  const kpiValue = kpiField ? response.data.rows[0]?.[kpiField] : undefined
  const visualChartTypes = ['bar', 'line', 'area', 'scatter', 'pie']
  const hasVisualChart = Boolean(
    response.chart_spec && visualChartTypes.includes(response.chart_spec.type) && response.chart_spec.x && response.chart_spec.y && response.data.rows.length > 0
  )
  const [showTable, setShowTable] = useState(!hasVisualChart)
  const showTableDetail = expandForExport || showTable
  const statusStyles: Record<Exclude<ChatResponse['status'], 'ERROR'>, string> = {
    SUCCESS: 'bg-emerald-50 text-emerald-700',
    CLARIFICATION: 'bg-amber-50 text-amber-700',
    clarification_required: 'bg-amber-50 text-amber-700',
    NO_DATA: 'bg-slate-100 text-slate-600',
    UNSUPPORTED: 'bg-slate-100 text-slate-600',
  }

  const provenance = parseDataProvenance(response.answer.data_reference)
  const executiveView = isExecutiveAudience() && chatInlineEvidence
  const dataNote = mergeDataNotes(response.answer.caveats, provenance, {
    hideInternalCodes: isExecutiveAudience(),
    scope: response.calculation?.scope,
  })
  // The agent's report writes its own small comparison table; a normal answer's table would repeat the data grid.
  const omitTablesInProse = response.data.rows.length > 0 && response.strategy !== 'agent'
  const sectionLabels = answerSectionLabels(response.language)

  const showEvidenceBlock =
    response.chart_spec?.type === 'kpi' ||
    hasVisualChart ||
    response.data.rows.length > 0

  const provenanceSources = provenance?.sources ?? []
  const hasDataNoteContent = Boolean(dataNote || provenanceSources.length > 0)
  const executiveQueryOnlyExpand =
    executiveView &&
    presentationTier === 1 &&
    Boolean(response.governed_sql?.trim())
  const displayDataNote = executiveView ? noteForExecutive(dataNote, provenanceSources) : dataNote
  const showDataNoteBlock = executiveView ? Boolean(displayDataNote) : hasDataNoteContent
  /** Welcome / prose-only: tuck note into the main card as a footnote */
  const dataNoteInNarrative = hasDataNoteContent && !showEvidenceBlock
  const chartFirst = hasVisualChart
  const compactSingleRow =
    !hasVisualChart &&
    response.chart_spec?.type !== 'kpi' &&
    response.data.rows.length === 1
      ? compactSingleRowEvidence(response.data.columns, response.data.rows)
      : null
  const ragProseOnly = isRagResponse(response)
  const tier1Narrative = tier1ShowNarrativeEnabled()
  const hideTier1Narrative = chatInlineEvidence && presentationTier === 1 && !tier1Narrative
  const showTier1Insights = presentationTier === 1 && tier1Narrative
  const showExecutiveSummary =
    !ragProseOnly &&
    response.answer.executive_summary.trim() !== response.answer.direct_answer.trim() &&
    !hideTier1Narrative
  const hasAnalysisBody =
    showExecutiveSummary ||
    (!ragProseOnly && response.answer.insights.length > 0) ||
    (!ragProseOnly && response.answer.business_implications.length > 0) ||
    dataNoteInNarrative

  const headerRow = (
    <div className="flex flex-wrap items-center justify-between gap-3">
      {presentation.title ? <div className="type-answer-kicker">{presentation.title}</div> : <div />}
      <div className="flex flex-wrap items-center gap-2">
        <ContextModeBadge response={response} executive={executiveView || isExecutiveAudience()} />
        {presentation.showStatusChip && presentation.statusChip && presentation.statusChip !== 'ERROR' && (
          <span className={`type-chip rounded-full px-2.5 py-0.5 ${statusStyles[presentation.statusChip]}`}>
            {presentation.statusChip}
          </span>
        )}
      </div>
    </div>
  )

  const governedWarning = missingGovernedEvidence ? (
    <p className="answer-response-metadata rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-amber-900">
      The narrative below is not linked to a governed query (no query_id or data rows). Ask the analytic question again or use a starter question.
    </p>
  ) : null

  const clarificationBlock = (() => {
    const choices = clarificationChoices(response)
    if (!choices?.length || !onClarificationPick) return null
    return (
      <div className="answer-section-divider flex flex-wrap gap-2 !pt-3" role="group" aria-label="Clarification choices">
        {choices.map(choice => (
          <button
            key={choice.id}
            type="button"
            disabled={clarificationDisabled}
            onClick={() => onClarificationPick(choice)}
            className="rounded-xl border border-violet-200 bg-violet-50 px-3 py-2 text-left text-xs font-semibold text-cloudera-violet transition-colors hover:border-cloudera-violet/50 hover:bg-violet-100 disabled:opacity-50"
          >
            {choice.label}
          </button>
        ))}
      </div>
    )
  })()

  const followUps = response.status === 'SUCCESS' ? (response.answer.follow_up_questions ?? []).filter(q => q.trim()).slice(0, 2) : []
  const proposedActions = response.status === 'SUCCESS' ? response.proposed_actions ?? [] : []
  const nextQuestionsBlock =
    onFollowUp && followUps.length > 0 ? (
      <div className="answer-section-divider !pt-3" role="group" aria-label="Suggested next questions" data-testid="follow-up-questions">
        <div className="mb-2 text-sm text-slate-600">{sectionLabels.askNext}</div>
        <div className="flex flex-col items-start gap-2">
          {followUps.map(question => (
            <button
              key={question}
              type="button"
              disabled={clarificationDisabled}
              onClick={() => onFollowUp(question)}
              className="rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-left text-sm text-slate-700 transition-colors hover:border-cloudera-orange/50 hover:bg-orange-50 disabled:opacity-50"
            >
              {question}
            </button>
          ))}
        </div>
      </div>
    ) : null
  // What to do next: the actions the agent proposes (each approved before it runs), then the questions to ask next.
  const followUpBlock =
    proposedActions.length > 0 || nextQuestionsBlock ? (
      <>
        {proposedActions.length > 0 && <ProposedActions actions={proposedActions} language={response.language} requestId={response.request_id} />}
        {nextQuestionsBlock}
      </>
    ) : null

  const insightsBlock =
    !ragProseOnly && response.answer.insights.length > 0 ? (
      <div className="answer-section-divider space-y-3">
        <div className="type-section-label flex items-center gap-2">
          <Lightbulb size={14} className="text-cloudera-orange" aria-hidden />
          {response.strategy === 'conversational' ? 'What you can ask about' : sectionLabels.insights}
        </div>
        <ul className="answer-prose-secondary space-y-2.5">
          {response.answer.insights.map(item => (
            <li key={item} className="flex gap-2">
              <span className="text-cloudera-orange" aria-hidden>
                •
              </span>
              <span>{item}</span>
            </li>
          ))}
        </ul>
      </div>
    ) : null

  const implicationsBlock =
    !ragProseOnly && response.answer.business_implications.length > 0 ? (
      <div className="answer-section-divider space-y-3">
        <div className="type-section-label">{sectionLabels.implications}</div>
        <div className="rounded-lg border border-slate-200/90 bg-slate-50/50 p-4 shadow-[inset_3px_0_0_0_rgba(154,140,255,0.55)]">
          <ul className="answer-implication-card space-y-2.5">
            {response.answer.business_implications.map(item => (
              <li key={item} className="flex gap-2">
                <span className="text-cloudera-violet/80 shrink-0" aria-hidden>
                  •
                </span>
                <span>{item}</span>
              </li>
            ))}
          </ul>
        </div>
      </div>
    ) : null

  // An answer from an origin to a destination (terminal to province) is drawn as routes, in place of a long bar chart.
  const chatRoutes = isRagResponse(response) ? null : detectRoutes(response.data.columns, response.data.rows, response.data.geo_points)
  const chatDocumentSplit = Boolean(
    presentationTier === 3 && reportArtifact && !expandForExport,
  )

  if (chatDocumentSplit) {
    // A big answer keeps its story in the chat (the answer, what it means, the top findings); the full analysis,
    // the table and the chart stay in the panel behind the card.
    const answerText = response.answer.direct_answer.trim()
    // A long category list (32 provinces) is a table or a map, not a chart to read in the chat: the panel has it.
    const inlineChart = !chatRoutes && hasVisualChart && !ragProseOnly && response.data.rows.length <= INLINE_CHART_MAX_ROWS
    const topInsights = ragProseOnly ? [] : response.answer.insights.filter(item => item.trim()).slice(0, CHAT_TOP_INSIGHTS)
    const moreInsights = ragProseOnly ? 0 : Math.max(0, response.answer.insights.length - topInsights.length)
    return (
      <div aria-label="AI response" className="chat-response-typography flex flex-col gap-3">
        <section className="answer-surface space-y-3">
          {headerRow}
          {governedWarning}
          <AnswerProse text={answerText} omitTables={omitTablesInProse} variant="main" />
          {chatRoutes && (
            <div data-testid="chat-route-map">
              <RouteMap compact rows={response.data.rows} detection={chatRoutes} onAsk={onFollowUp} {...routeMapContext(response)} />
            </div>
          )}
          {inlineChart && (
            <div data-testid="chat-inline-chart">
              <AnswerChart chart={response.chart_spec} rows={response.data.rows} embedded className="!mb-0" exportId={response.request_id} metric={chartMetric(response)} overall={response.data.overall_value ?? null} />
            </div>
          )}
          {showExecutiveSummary && (
            <AnswerProse text={response.answer.executive_summary} omitTables={omitTablesInProse} variant="support" />
          )}
          {topInsights.length > 0 && (
            <ul className="answer-prose-secondary space-y-2" data-testid="chat-top-insights">
              {topInsights.map(item => (
                <li key={item} className="flex gap-2">
                  <span className="text-cloudera-orange" aria-hidden>
                    •
                  </span>
                  <span>{item}</span>
                </li>
              ))}
              {moreInsights > 0 && <li className="text-xs text-slate-500">+{moreInsights} more in the analysis</li>}
            </ul>
          )}
          {clarificationBlock}
          {followUpBlock}
        </section>
        <ReportArtifactCard
          title={reportArtifact!.title}
          subtitle={isRagResponse(response) ? 'Sources' : appConfig.reportDocumentLabel}
          active={reportArtifact!.active}
          onOpen={reportArtifact!.onOpen}
        />
        {isRagResponse(response) && ragCitationCount(response) > 0 ? (
          <button
            type="button"
            className="text-left text-xs font-semibold text-cloudera-navy hover:underline"
            data-testid="rag-view-sources"
            onClick={onViewRagSources}
          >
            {ragCitationCount(response)} source{ragCitationCount(response) === 1 ? '' : 's'} · View sources
          </button>
        ) : null}
        <ResponseFooter
          response={response}
          processSnapshot={processSnapshot}
          sessionId={sessionId}
          enableFeedback
          variant="inline"
          metadataClassName="answer-response-metadata"
          onDownloadPdf={expandForExport || reportArtifact || onOpenWorkspace ? undefined : onDownloadPdf}
          downloadingPdf={downloadingPdf}
        />
      </div>
    )
  }

  const kpiOnlyBlock =
    response.chart_spec?.type === 'kpi' ? (
      <div className="max-w-md">
        <KpiCard label={response.chart_spec.title} value={kpiValue} format="" icon={BarChart3} />
      </div>
    ) : null

  const evidenceInner = showEvidenceBlock && !chatInlineEvidence ? (
    <>
      {response.chart_spec?.type === 'kpi' && (
        <div className="max-w-md">
          <KpiCard label={response.chart_spec.title} value={kpiValue} format="" icon={BarChart3} />
        </div>
      )}

      {chatRoutes && (
        <div data-testid="chat-route-map">
          <RouteMap compact rows={response.data.rows} detection={chatRoutes} onAsk={onFollowUp} {...routeMapContext(response)} />
        </div>
      )}
      {hasVisualChart && !chatRoutes && (
        <AnswerChart chart={response.chart_spec} rows={response.data.rows} embedded className="!mb-0" exportId={response.request_id} metric={chartMetric(response)} overall={response.data.overall_value ?? null} />
      )}

      {response.data.rows.length > 0 && (
        <div className={hasVisualChart ? 'answer-section-divider-compact -mt-2 space-y-1 !pb-0' : 'space-y-3'}>
          {!hasVisualChart && !compactSingleRow && <div className="type-section-label">Data table</div>}
          {!hasVisualChart && compactSingleRow && <div className="type-section-label">Key figure</div>}
          {hasVisualChart && !expandForExport && (
            <button
              type="button"
              onClick={() => setShowTable(previous => !previous)}
              className="answer-table-toggle -mx-1 flex w-full items-center gap-1.5 rounded-lg px-1 py-1 text-left transition-colors hover:bg-slate-50 hover:text-cloudera-navy"
            >
              <Table2 size={13} className="text-cloudera-orange" aria-hidden />
              {showTable ? 'Hide table detail' : 'Show table detail'}
              <ChevronDown size={13} className={`ml-auto transition-transform ${showTable ? 'rotate-180' : ''}`} />
            </button>
          )}
          {showTableDetail &&
            (compactSingleRow && !hasVisualChart ? (
              <SingleRowEvidence
                compact={compactSingleRow}
                metric={response.data.governed_metric ?? undefined}
                unitFormat={response.data.unit_format ?? undefined}
                title={response.chart_spec?.title ?? undefined}
              />
            ) : comparisonKind(response.data.columns) ? (
              <ComparisonSummary response={response} />
            ) : (
              <div className="overflow-hidden rounded-lg border border-slate-200/90 bg-white">
                <DataTable
                  columns={response.data.columns}
                  rows={response.data.rows}
                  metric={response.data.governed_metric ?? undefined}
                  unitFormat={response.data.unit_format ?? undefined}
                />
              </div>
            ))}
        </div>
      )}
    </>
  ) : null

  // One card: the answer, its evidence, the narrative and the details. Reports and exports keep the separate cards.
  const singleCard = !expandForExport && !(presentationTier === 3 && reportArtifact) && !onOpenWorkspace
  const detailsInSurface = singleCard
  const evidenceSpacing = hasVisualChart ? 'space-y-0' : 'space-y-3'
  const evidenceBlock =
    evidenceInner && !singleCard ? <section className={`answer-surface ${evidenceSpacing}`}>{evidenceInner}</section> : null

  const expandShown =
    ((chatInlineEvidence && shouldShowChatExpand(response, presentationTier)) || executiveQueryOnlyExpand) &&
    !expandForExport
  // The data source note lives inside the expandable details when there are any; otherwise it stays on its own.
  const noteInExpand = detailsInSurface && expandShown && showDataNoteBlock && !dataNoteInNarrative
  const dataNoteBlock = (
    <DataNote
      note={displayDataNote}
      sources={provenanceSources}
      inChatResponse
      noteLabel={executiveView ? '' : 'Data note.'}
      hideSourceChips={executiveView}
    />
  )

  const detailRows = (
    <>
      {response.calculation && !expandForExport && !isRagResponse(response) && !expandShown ? <CalculationNoteBlock note={response.calculation} embedded /> : null}

      {expandShown ? (
        <ChatAnalysisDetailsExpand
          calculation={response.calculation && !expandForExport && !isRagResponse(response) ? response.calculation : null}
          response={response}
          tier={presentationTier}
          kpiBlock={kpiOnlyBlock}
          tableBlock={expandTableBlock(response)}
          executiveMode={executiveView}
          executiveQueryOnly={executiveQueryOnlyExpand}
          embedded
          footer={noteInExpand ? dataNoteBlock : null}
        />
      ) : null}
    </>
  )

  const narrativeInner = chartFirst && hasAnalysisBody ? (
    <>
      {showExecutiveSummary && (
        <AnswerProse text={response.answer.executive_summary} omitTables={omitTablesInProse} variant="support" />
      )}
      {!chatInlineEvidence || presentationTier >= 2 || showTier1Insights ? insightsBlock : null}
      {!chatInlineEvidence || presentationTier >= 2 ? implicationsBlock : null}
      {dataNoteInNarrative && (
        <div className={showExecutiveSummary || insightsBlock || implicationsBlock ? 'answer-section-divider !pt-3' : ''}>
          <DataNote note={dataNote} sources={provenanceSources} inChatResponse />
        </div>
      )}
    </>
  ) : null

  return (
    <div aria-label="AI response" className="chat-response-typography flex flex-col gap-4">
      <section className="answer-surface space-y-3">
        {headerRow}
        {governedWarning}
        <div className="space-y-2">
          <AnswerProse
            text={response.answer.direct_answer}
            omitTables={omitTablesInProse}
            variant={ragProseOnly && response.status === 'SUCCESS' ? 'secondary' : 'main'}
          />
          {figure !== null && !ragProseOnly ? <FigureCallout response={response} value={figure} /> : null}
          {!chartFirst && showExecutiveSummary && !ragProseOnly && (
            <AnswerProse text={response.answer.executive_summary} omitTables={omitTablesInProse} variant="support" />
          )}
        </div>
        {clarificationBlock}
        {!chartFirst && (
          <>
            {!chatInlineEvidence || presentationTier >= 2 || showTier1Insights ? insightsBlock : null}
            {!chatInlineEvidence || presentationTier >= 2 ? implicationsBlock : null}
            {dataNoteInNarrative && showDataNoteBlock && (
              <div className="answer-section-divider !pt-3">
                <DataNote
                  note={displayDataNote}
                  sources={provenanceSources}
                  inChatResponse
                  noteLabel={executiveView ? '' : 'Data note.'}
                  hideSourceChips={executiveView}
                />
              </div>
            )}
          </>
        )}
        {singleCard && evidenceInner ? <div className={`answer-section-divider ${evidenceSpacing}`}>{evidenceInner}</div> : null}
        {singleCard && narrativeInner ? <div className="answer-section-divider space-y-3">{narrativeInner}</div> : null}
        {singleCard ? followUpBlock : null}
        {detailsInSurface ? (
          <div className="-mx-4 -mb-4 mt-1 divide-y divide-slate-200/80 overflow-hidden rounded-b-xl border-t border-slate-200/80 empty:hidden sm:-mx-5 sm:-mb-5">
            {detailRows}
            {showDataNoteBlock && !dataNoteInNarrative && !noteInExpand ? (
              <div className="px-4 py-3 sm:px-5">{dataNoteBlock}</div>
            ) : null}
          </div>
        ) : null}
      </section>

      {evidenceBlock}

      {chartFirst && hasAnalysisBody && !singleCard && (
        <section className="answer-surface space-y-3">
          {showExecutiveSummary && (
            <AnswerProse text={response.answer.executive_summary} omitTables={omitTablesInProse} variant="support" />
          )}

      {!singleCard ? followUpBlock : null}
          {!chatInlineEvidence || presentationTier >= 2 || showTier1Insights ? insightsBlock : null}
          {!chatInlineEvidence || presentationTier >= 2 ? implicationsBlock : null}
          {dataNoteInNarrative && (
            <div className={showExecutiveSummary || insightsBlock || implicationsBlock ? 'answer-section-divider !pt-3' : ''}>
              <DataNote note={dataNote} sources={provenanceSources} inChatResponse />
            </div>
          )}
        </section>
      )}

      {presentationTier === 3 && reportArtifact && (
        <ReportArtifactCard
          title={reportArtifact.title}
          subtitle={appConfig.reportDocumentLabel}
          active={reportArtifact.active}
          onOpen={reportArtifact.onOpen}
        />
      )}

      {!detailsInSurface ? (
        <div className="divide-y divide-slate-200/80 overflow-hidden rounded-xl border border-slate-200 bg-white empty:hidden">
          {detailRows}
        </div>
      ) : null}

      {onOpenWorkspace ? (
        <button
          type="button"
          onClick={onOpenWorkspace}
          className="text-left text-xs font-semibold text-cloudera-navy underline-offset-2 hover:underline"
        >
          Open {appConfig.reportDocumentLabel}
        </button>
      ) : null}

      <div className={`answer-meta-stack ${dataNoteInNarrative || isRagResponse(response) ? 'answer-meta-stack-flush' : ''}`}>
        {isRagResponse(response) && ragCitationCount(response) > 0 ? (
          <RagSourcesList citations={response.citations ?? []} onViewSources={onViewRagSources} defaultOpen={expandForExport} />
        ) : null}
        {showDataNoteBlock && !dataNoteInNarrative && !detailsInSurface && (
          <DataNote
            note={displayDataNote}
            sources={provenanceSources}
            inChatResponse
            noteLabel={executiveView ? '' : 'Data note.'}
            hideSourceChips={executiveView}
          />
        )}
        <ResponseFooter
          response={response}
          processSnapshot={processSnapshot}
          sessionId={sessionId}
          enableFeedback
          variant="inline"
          metadataClassName="answer-response-metadata"
          onDownloadPdf={expandForExport || reportArtifact || onOpenWorkspace ? undefined : onDownloadPdf}
          downloadingPdf={downloadingPdf}
        />
      </div>
    </div>
  )
}
