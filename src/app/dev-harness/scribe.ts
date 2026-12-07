import type {
  ScribeContactChoice,
  ScribeEntryPoint,
  ScribeInputSource,
  ScribeUndoSource,
} from '@/features/scribe/types'
import type {
  ScribeStatusWire,
  StepRequest,
  UsageSnapshotWire,
} from '@/features/scribe/lib/wire'
import {
  hasScribeClientOverride,
  setScribeClientOverride,
} from '@/features/scribe/lib/defaultClient'
import { ulid } from '@/features/scribe/lib/ulid'
import { scribeRuntime } from '@/features/scribe/runtime/deps'
import {
  conversationBudget,
  retryScribeTurn,
  sendScribeMessage,
} from '@/features/scribe/runtime/turnLoop'
import {
  abortTurn,
  getRun,
  useScribeRuns,
} from '@/features/scribe/runtime/runs'
import {
  refreshDeviceGate,
  refreshStatus,
  refreshUsage,
} from '@/features/scribe/runtime/status'
import {
  buildScribeContext,
  readScribeStores,
} from '@/features/scribe/runtime/snapshot'
import { RefRegistry, emptyRefTable } from '@/features/scribe/runtime/refs'
import { deviceTimeZone, appLocale } from '@/features/scribe/lib/locale'
import { toolDefinitions } from '@/features/scribe/runtime/wireTools'
import { jsonBytes } from '@/features/scribe/runtime/budget'
import { toScribeProposal } from '@/features/scribe/proposals/cards'
import {
  addScribeProposal,
  chooseProposalContact,
  dismissScribeProposal,
  findProposal,
  setProposalConsent,
  toggleProposalCard,
  undoScribeProposalNow,
} from '@/features/scribe/proposals/actions'
import { useScribeConversations } from '@/features/scribe/stores/conversations'
import { useScribeLedger } from '@/features/scribe/stores/ledger'
import {
  acceptScribeTerms,
  useScribeConsent,
} from '@/features/scribe/stores/consent'
import { noteUsage, useScribeUsageStore } from '@/features/scribe/stores/usage'
import { currentUsageSnapshot } from '@/features/scribe/lib/usageSnapshot'
import {
  INITIAL_GATE,
  noteGate,
  scribeLimits,
  useScribeStatusStore,
  type ScribeDeviceGate,
} from '@/features/scribe/stores/status'
import { listLegacyImports } from '@/features/scribe/legacy/notesImportLedger'
import { scribeAvailability } from '@/features/scribe/hooks/useScribeAvailability'
import { conversationSummary } from '@/features/scribe/hooks/useScribeHistory'
import { SCRIBE_TOOLS } from '@/features/scribe/tools'
import { MMKV } from 'react-native-mmkv'
import useContacts from '@/stores/contactsStore'
import useConversations from '@/stores/conversationStore'
import useServiceReport from '@/stores/serviceReport'
import { usePreferences } from '@/stores/preferences'
import {
  setScribeMemoryEnabled,
  setScribeMemoryText,
  useScribeMemory,
} from '@/features/scribe/stores/memory'
import { refreshScribeSuggestions } from '@/features/scribe/runtime/suggestions'
import {
  bustScribeSuggestionsSelection,
  clearScribeSuggestionsCache,
  useScribeSuggestionsStore,
} from '@/features/scribe/stores/suggestions'
import { allTimeEntries } from '@/features/scribe/runtime/snapshot'
import { getOnline } from '@/lib/http/online'
import { appVersion, useUpdateRequired } from '@/lib/appUpdate'
import {
  callsStep,
  fake,
  FAKE_SCRIPT_NAMES,
  fakeScribeClient,
  type FakeCall,
  fakeStatus,
  fakeUsage,
  queueScript,
  type FakeScriptName,
} from '@/app/dev-harness/scribeFake'

let last: unknown = null

const currentSnapshot = () => {
  const snapshot = useScribeUsageStore.getState().snapshot
  return snapshot ? currentUsageSnapshot(snapshot, Date.now()) : null
}

const tracked = (work: () => Promise<unknown>) => {
  last = null
  void work()
    .then((value) => {
      last = value ?? { done: true }
    })
    .catch((error: unknown) => {
      last = { error: String(error) }
    })
  return 'started'
}

export function scribeContextSize() {
  const stores = readScribeStores()
  const context = buildScribeContext(stores, new RefRegistry(emptyRefTable()), {
    now: new Date(),
    locale: appLocale(),
    tz: deviceTimeZone(),
  })
  const tools = toolDefinitions(SCRIBE_TOOLS)
  return {
    contextBytes: jsonBytes(context),
    contacts: context.contacts.length,
    contactsTruncated: context.contactsTruncated,
    plans: context.plans.length,
    toolsBytes: jsonBytes(tools),
    tools: tools.length,
  }
}

function conversationView(id: string) {
  const conversation = useScribeConversations.getState().conversations[id]
  if (!conversation) return null
  const stores = readScribeStores()
  return {
    ...conversationSummary(conversation),
    run: getRun(id),
    streaming: useScribeRuns.getState().streaming[id]?.text ?? null,
    budget: conversationBudget(conversation, {
      tools: SCRIBE_TOOLS,
      limits: scribeLimits,
    }),
    lastInputTokens: conversation.lastInputTokens,
    contextFull: conversation.contextFull,
    suspendedStep: conversation.suspended?.step ?? null,
    pendingProposalId: conversation.pendingProposalId,
    queuedOutcomes: conversation.outcomes.map((outcome) => outcome.outcome),
    messages: conversation.messages.map((message) => ({
      role: message.role,
      blocks: message.content.map((block) => block.type),
    })),
    items: conversation.items.map((item) =>
      item.type === 'proposal'
        ? {
            type: item.type,
            proposal: toScribeProposal(
              conversation.proposals[item.proposalId],
              stores
            ),
          }
        : item
    ),
  }
}

export const scribeHarness = {
  get last() {
    return last
  },
  scripts: FAKE_SCRIPT_NAMES,
  fake,

  enableFake: (on = true) => {
    setScribeClientOverride(on ? fakeScribeClient : null)
    useScribeStatusStore.setState({ fetchedAt: 0 })
    void refreshStatus({ force: true })
    return hasScribeClientOverride()
  },
  usingFake: hasScribeClientOverride,

  script: (name: FakeScriptName) => queueScript(name),

  scriptCalls: (calls: (body: StepRequest) => FakeCall[]) => {
    fake.queue.push(callsStep(calls))
    return fake.queue.length
  },
  clearScript: () => {
    fake.queue.length = 0
    return 0
  },
  setFakeStatus: (change: Partial<ScribeStatusWire>) => {
    fake.status = fakeStatus(change)
    return tracked(() => refreshStatus({ force: true }))
  },

  setFakeUsage: (change: Partial<UsageSnapshotWire>) => {
    fake.usage = fakeUsage(change)
    noteUsage(fake.usage)
    return fake.usage
  },

  setGate: (change: Partial<ScribeDeviceGate>) => {
    if (Object.keys(change).length === 0) {
      noteGate(INITIAL_GATE)
      return tracked(refreshDeviceGate)
    }
    noteGate(change)
    return useScribeStatusStore.getState().gate
  },

  send: (
    text: string,
    options: {
      conversationId?: string
      entry?: ScribeEntryPoint
      source?: ScribeInputSource
    } = {}
  ) => {
    const conversationId = options.conversationId ?? ulid()
    tracked(() =>
      sendScribeMessage(scribeRuntime(), conversationId, {
        text,
        entry: options.entry ?? 'conversation',
        source: options.source ?? 'keyboard',
      })
    )
    return conversationId
  },

  injectProposal: (
    script: FakeScriptName = 'planAndLog',
    text = 'Plan 2 hours tomorrow at 9 and log an hour and a half for today'
  ) => {
    setScribeClientOverride(fakeScribeClient)
    queueScript(script)
    return scribeHarness.send(text)
  },
  retry: (conversationId: string) =>
    tracked(() => retryScribeTurn(scribeRuntime(), conversationId)),
  stop: (conversationId: string) => {
    abortTurn(conversationId)
    return getRun(conversationId).phase
  },
  refresh: () =>
    tracked(async () => {
      await refreshStatus({ force: true })
      await refreshUsage({ force: true })
      return { status: useScribeStatusStore.getState().status }
    }),

  availability: () =>
    scribeAvailability({
      enabled: usePreferences.getState().scribeAiEnabled,
      status: useScribeStatusStore.getState().status,
      online: getOnline(),
      updateRequiredByServer:
        useUpdateRequired.getState().required?.source === 'server',
      appVersion: appVersion(),
      gate: useScribeStatusStore.getState().gate,
      devClient: useScribeStatusStore.getState().devClient,
      usage: currentSnapshot(),
    }),
  state: () => {
    const status = useScribeStatusStore.getState()
    return {
      fake: hasScribeClientOverride(),
      queuedSteps: fake.queue.length,
      status: status.status,
      statusFailed: status.failed,
      gate: status.gate,
      usage: useScribeUsageStore.getState().snapshot,
      hasFinishedTurn: useScribeConversations.getState().hasFinishedTurn,
      conversations: Object.values(
        useScribeConversations.getState().conversations
      )
        .map(conversationSummary)
        .sort((a, b) => b.updatedAt - a.updatedAt),
      undoable: Object.keys(useScribeLedger.getState().records),
      legacyImports: listLegacyImports(),
    }
  },
  conversation: conversationView,

  latest: () => {
    const newest = Object.values(
      useScribeConversations.getState().conversations
    ).sort((a, b) => b.updatedAt - a.updatedAt)[0]
    return newest ? conversationView(newest.id) : null
  },
  proposal: (proposalId: string) => {
    const stored = findProposal(
      useScribeConversations.getState().conversations,
      proposalId
    )
    return stored ? toScribeProposal(stored, readScribeStores()) : null
  },
  toggle: (proposalId: string, cardId: string) => {
    toggleProposalCard(proposalId, cardId)
    return scribeHarness.proposal(proposalId)
  },
  choose: (proposalId: string, cardId: string, choice: ScribeContactChoice) => {
    chooseProposalContact(proposalId, cardId, choice)
    return scribeHarness.proposal(proposalId)
  },

  agree: (proposalId: string, cardId: string, agreed = true) => {
    setProposalConsent(proposalId, cardId, agreed)
    return scribeHarness.proposal(proposalId)
  },
  add: (proposalId: string) => addScribeProposal(proposalId),
  dismiss: (proposalId: string) => {
    dismissScribeProposal(proposalId)
    return scribeHarness.proposal(proposalId)?.status ?? null
  },
  undo: (proposalId: string, source: ScribeUndoSource = 'toast') =>
    undoScribeProposalNow(proposalId, source),
  seedLegacyImport,
  contextSize: scribeContextSize,

  requests: () => fake.requests,

  clear: () => {
    clearScribeLocalData()
    return 'cleared'
  },

  memory: () => useScribeMemory.getState(),

  setMemory: (text: string, enabled = true) => {
    setScribeMemoryText(text)
    setScribeMemoryEnabled(enabled)
    return useScribeMemory.getState()
  },

  consent: () => useScribeConsent.getState(),

  acceptConsent: () => {
    acceptScribeTerms()
    return useScribeConsent.getState()
  },

  resetConsent: () => {
    useScribeConsent.setState(useScribeConsent.getInitialState(), true)
    return useScribeConsent.getState()
  },

  suggestions: () => useScribeSuggestionsStore.getState(),

  refreshSuggestions: (force = true) =>
    tracked(() => refreshScribeSuggestions({ force })),

  bustSuggestions: () => {
    bustScribeSuggestionsSelection()
    return useScribeSuggestionsStore.getState()
  },

  clearSuggestions: () => {
    clearScribeSuggestionsCache()
    return useScribeSuggestionsStore.getState()
  },

  stores: {
    consent: useScribeConsent,
    conversations: useScribeConversations,
    ledger: useScribeLedger,
    memory: useScribeMemory,
    suggestions: useScribeSuggestionsStore,
    usage: useScribeUsageStore,
    status: useScribeStatusStore,
    runs: useScribeRuns,
  },
}

function seedLegacyImport(daysAgo = 3): string {
  const acceptedAt = Date.now() - daysAgo * 86_400_000
  const id = `legacy-${acceptedAt}`
  const date = new Date(acceptedAt)
  const contactId = `${id}-contact`
  const visitId = `${id}-visit`
  const entryId = `${id}-entry`
  useContacts.getState().addContact({
    id: contactId,
    name: 'Priya Natarajan',
    createdAt: date,
    address: { line1: '18 Cedar Ln', city: 'San Francisco', state: 'CA' },
  })
  useConversations.getState().addConversation({
    id: visitId,
    contact: { id: contactId },
    date,
    isBibleStudy: false,
    note: 'Talked about the Bible’s view of family',
  })
  useServiceReport
    .getState()
    .addServiceReport({ id: entryId, hours: 1, minutes: 30, date })
  const entry = allTimeEntries(useServiceReport.getState().serviceReports).find(
    (candidate) => candidate.id === entryId
  )
  new MMKV({ id: 'notes-import-ledger' }).set(
    `entry:${id}`,
    JSON.stringify({
      hash: id,
      state: 'done',
      summary: 'Notes from the cart',
      acceptedAt,
      updatedAt: acceptedAt,
      commit: {
        insertedContactIds: [contactId],
        insertedVisitIds: [visitId],
        insertedTimeEntries: entry ? [entry] : [],
        insertedCategoryIds: [],
        insertedCustomFieldDefIds: [],
        publisherChange: null,
      },
    })
  )
  return id
}

export function clearScribeLocalData(): void {
  for (const id of Object.keys(useScribeConversations.getState().conversations))
    abortTurn(id)
  useScribeConversations.setState(
    useScribeConversations.getInitialState(),
    true
  )
  useScribeLedger.setState(useScribeLedger.getInitialState(), true)
  useScribeUsageStore.setState(useScribeUsageStore.getInitialState(), true)
  useScribeRuns.setState(useScribeRuns.getInitialState(), true)
  clearScribeSuggestionsCache()
}
