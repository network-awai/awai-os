// Canonical source for the application catalog (AWAI-4594, cut over in AWAI-4596).
// Edit this file directly; consumers import it. Validate with
// `node scripts/validate-applications-catalog.mts --check`.
// The retired generated JSON twin must not be recreated.
// A catalog entry is evidence of a declaration, never installation or authorization.

import type { Application } from "./core.mts";

export const applications: readonly Application[] = [
  {
    id: "app.aozora.awai.preview",
    title: "Aozora",
    ownerRepo: "network-awai/app-aozora-appview",
    tauri: [
      {
        repo: "network-awai/app-aozora",
        path: "packages/appview/awai/src-tauri/tauri.conf.json",
        revision: "74e98bb5277189be8f1b07a22ec4555ca8c26705"
      },
      {
        repo: "network-awai/app-aozora-appview",
        path: "awai/src-tauri/tauri.conf.json",
        revision: "42640ede2ea28b18e961307e561b7151816b604e"
      },
    ],
    apk: [],
    screens: ["ui://app.aozora.awai.preview/workspace"],
    actions: ["ws_preview_5f532e8e0f_put_state"],
    functions: ["ws_preview_5f532e8e0f_open", "ws_preview_5f532e8e0f_get_state"],
    binding: "workspace",
    kinds: ["Note"],
    prefix: "ws_preview_5f532e8e0f"
  },
  {
    id: "cloud.itonami.agent",
    title: "Itonami",
    ownerRepo: "cloud-itonami/itonami-agent",
    tauri: [
      {
        repo: "cloud-itonami/app-itonami-itonami-agent",
        path: "app/src-tauri/tauri.conf.json",
        revision: "90a7254b24f6c8b4f31fec95a9340598e0e398af"
      },
      {
        repo: "cloud-itonami/itonami-agent",
        path: "app/src-tauri/tauri.conf.json",
        revision: "90a7254b24f6c8b4f31fec95a9340598e0e398af"
      },
    ],
    apk: [],
    screens: ["ui://cloud.itonami.agent/workspace"],
    actions: ["ws_agent_e2fb36467f_put_state"],
    functions: ["ws_agent_e2fb36467f_open", "ws_agent_e2fb36467f_get_state"],
    binding: "workspace",
    kinds: ["Note"],
    prefix: "ws_agent_e2fb36467f"
  },
  {
    id: "cloud.itonami.app",
    title: "Cloud Itonami",
    ownerRepo: "cloud-itonami/app-itonami-cloud-itonami-app",
    tauri: [
      {
        repo: "cloud-itonami/app-itonami-cloud-itonami-app",
        path: "tauri/src-tauri/tauri.conf.json",
        revision: "9f0126b7714ada77e215f665c62cc136c843e412"
      },
    ],
    apk: [],
    screens: ["ui://cloud.itonami.app/workspace"],
    actions: ["ws_app_cf87a99a56_put_state"],
    functions: ["ws_app_cf87a99a56_open", "ws_app_cf87a99a56_get_state"],
    binding: "workspace",
    kinds: ["Note"],
    prefix: "ws_app_cf87a99a56"
  },
  {
    id: "cloud.itonami.arbitrage",
    title: "Awai Arbitrage",
    ownerRepo: "network-awai/app-itonami-arbitrage",
    tauri: [
      {
        repo: "network-awai/app-itonami-arbitrage",
        path: "src-tauri/tauri.conf.json",
        revision: "ecd22746a47c6c36c084bec45f2e554975140270"
      },
    ],
    apk: [],
    screens: ["ui://cloud.itonami.arbitrage/workspace"],
    actions: ["ws_arbitrage_532967404a_put_state"],
    functions: ["ws_arbitrage_532967404a_open", "ws_arbitrage_532967404a_get_state"],
    binding: "workspace",
    kinds: [
      "ActivationRequest",
      "AllowlistEntry",
      "ArbitrageOpportunity",
      "ArbitrageSignal",
      "BotProfile",
      "CapPolicy",
      "CronJob",
      "DonationIntake",
      "EvidenceArtifact",
      "GateEvaluation",
      "KillSwitch",
      "MeasurementRun",
      "PriceObservation",
      "RevenueAllocation",
      "TradeDesign",
      "WorkerFacade",
    ],
    prefix: "ws_arbitrage_532967404a"
  },
  {
    id: "cloud.itonami.manabi-cert-prep",
    title: "Manabi Cert Prep",
    ownerRepo: "network-awai/app-itonami-manabi-cert-prep",
    tauri: [
      {
        repo: "network-awai/app-itonami-manabi-cert-prep",
        path: "tauri/src-tauri/tauri.conf.json",
        revision: "5de7f97c00ce803ad369bd5b28147c28b7ed93ba"
      },
    ],
    apk: [],
    screens: ["ui://cloud.itonami.manabi-cert-prep/workspace"],
    actions: ["ws_manabi_cert_prep_98aa822491_put_state"],
    functions: ["ws_manabi_cert_prep_98aa822491_open", "ws_manabi_cert_prep_98aa822491_get_state"],
    binding: "workspace",
    kinds: ["Note"],
    prefix: "ws_manabi_cert_prep_98aa822491"
  },
  {
    id: "network.awai.baminiku.dev",
    title: "baminiku",
    ownerRepo: "network-awai/app-baminiku",
    tauri: [
      {
        repo: "network-awai/app-baminiku",
        path: "awai/src-tauri/tauri.conf.json",
        revision: "26fa1942ef8f2ecc0ef709f9d688e16c3da1ef77"
      },
    ],
    apk: [],
    screens: ["ui://network.awai.baminiku.dev/workspace"],
    actions: ["ws_dev_bc3aafe69b_put_state"],
    functions: ["ws_dev_bc3aafe69b_open", "ws_dev_bc3aafe69b_get_state"],
    binding: "workspace",
    kinds: ["Note"],
    prefix: "ws_dev_bc3aafe69b"
  },
  {
    id: "network.awai.bunsho",
    title: "Bunsho",
    ownerRepo: "cloud-itonami/app-itonami-bunsho",
    tauri: [
      {
        repo: "cloud-itonami/app-itonami-bunsho",
        path: "ui/src-tauri/tauri.conf.json",
        revision: "31bbeb13d7212f4f76fdcbd95c761acc378296da"
      },
      {
        repo: "network-awai/app-itonami-bunsho",
        path: "ui/src-tauri/tauri.conf.json",
        revision: "31bbeb13d7212f4f76fdcbd95c761acc378296da"
      },
    ],
    apk: [],
    screens: ["ui://network.awai.bunsho/app"],
    actions: [
      "bunsho_create_bunsho_document",
      "bunsho_promote_document_to_draft",
      "bunsho_initiate_cross_host_transfer",
      "bunsho_run_form_validation",
      "bunsho_archive_storage_backup",
      "bunsho_put_state",
    ],
    functions: [
      "bunsho_list_bunsho_document",
      "bunsho_list_document_gateway",
      "bunsho_list_transactional_storage",
      "bunsho_list_kotoba_sform",
      "bunsho_list_cross_host_session",
      "bunsho_list_validation_evidence",
      "bunsho_get_state",
    ],
    binding: "in-process",
    kinds: [
      "BunshoDocument",
      "CrossHostSession",
      "DocumentGateway",
      "KotobaSform",
      "TransactionalStorage",
      "ValidationEvidence",
    ]
  },
  {
    id: "network.awai.burauza",
    title: "Burauza",
    ownerRepo: "network-awai/app-burauza",
    tauri: [
      {
        repo: "network-awai/app-burauza",
        path: "src-tauri/tauri.conf.json",
        revision: "6b25d94d5502db1af15911afe4595fe49571fdad"
      },
      {
        repo: "network-awai/awai-os",
        path: "apps/burauza/src-tauri/tauri.conf.json",
        revision: "961b7f7e7f1aab3cee5695997e641d339857b173"
      },
    ],
    apk: [],
    screens: ["ui://network.awai.burauza/app"],
    actions: [
      "burauza_create_browsing_session",
      "burauza_close_browsing_session",
      "burauza_add_bookmark",
      "burauza_cancel_download",
      "burauza_create_bookmark_folder",
      "burauza_clear_browsing_history",
      "burauza_put_state",
    ],
    functions: [
      "burauza_list_browsing-session",
      "burauza_list_browser-tab",
      "burauza_list_bookmark",
      "burauza_list_bookmark-folder",
      "burauza_list_download-artifact",
      "burauza_list_browsing-history-entry",
      "burauza_get_state",
    ],
    binding: "in-process",
    kinds: [
      "Bookmark",
      "BookmarkFolder",
      "BrowserTab",
      "BrowsingHistoryEntry",
      "BrowsingSession",
      "DownloadArtifact",
    ]
  },
  {
    id: "network.awai.chosei",
    title: "Chosei",
    ownerRepo: "network-awai/app-chosei",
    tauri: [
      {
        repo: "network-awai/app-chosei",
        path: "ui/src-tauri/tauri.conf.json",
        revision: "3b4e58a6dcbaadceec1cd681f52cdbe2d6c3c741"
      },
      {
        repo: "network-awai/awai-os",
        path: "apps/chosei/ui/src-tauri/tauri.conf.json",
        revision: "961b7f7e7f1aab3cee5695997e641d339857b173"
      },
    ],
    apk: [],
    screens: ["ui://network.awai.chosei/app"],
    actions: [
      "chosei_add_candidate_slot",
      "chosei_answer_availability",
      "chosei_cancel_chosei_request",
      "chosei_create_chosei_request",
      "chosei_decide_chosei_slot",
      "chosei_send_chosei_invitation",
      "chosei_put_state",
    ],
    functions: [
      "chosei_availability_read",
      "chosei_candidate_slot_read",
      "chosei_chosei_decision_read",
      "chosei_chosei_invitation_read",
      "chosei_chosei_participant_read",
      "chosei_chosei_request_read",
      "chosei_get_state",
    ],
    binding: "in-process",
    kinds: [
      "Availability",
      "CandidateSlot",
      "ChoseiDecision",
      "ChoseiInvitation",
      "ChoseiParticipant",
      "ChoseiRequest",
    ]
  },
  {
    id: "network.awai.drive",
    title: "Awai Drive",
    ownerRepo: "network-awai/app-hozon",
    tauri: [
      {
        repo: "network-awai/app-hozon",
        path: "tauri/src-tauri/tauri.conf.json",
        revision: "5d1887e14bdc07176d7321d304c883d1a763fea6"
      },
    ],
    apk: [
      {
        catalog: "dev-20261217-r115",
        code: 2000,
        sha256: "4f41f56a95ee73cc7d7dc1b51ce5c655f065c91016005510742fea19f0b8322c",
        signer: "2507930b6c21b3c1cd0655527227dba75772096eff85e887bfcce2fb25b49b29"
      },
    ],
    screens: ["ui://network.awai.drive/app"],
    actions: [
      "hozon_upload_file",
      "hozon_rename_file",
      "hozon_move_file",
      "hozon_star_file",
      "hozon_view_file",
      "hozon_trash_file",
      "hozon_restore_file",
      "hozon_delete_file",
      "hozon_create_folder",
      "hozon_rename_folder",
      "hozon_trash_folder",
      "hozon_restore_folder",
      "hozon_create_shared_space",
      "hozon_share_file",
      "hozon_share_folder",
      "hozon_add_shared_space_member",
      "hozon_change_permission_role",
      "hozon_unshare",
      "hozon_upload_revision",
      "hozon_restore_revision",
      "hozon_add_comment",
      "hozon_resolve_comment",
      "hozon_delete_comment",
      "hozon_seal_encrypted_file",
      "hozon_revoke_encrypted_file",
      "hozon_register_device_host",
      "hozon_set_device_online",
      "hozon_capture_sync_snapshot",
      "hozon_put_state",
    ],
    functions: [
      "hozon_file_read",
      "hozon_folder_read",
      "hozon_shared_space_read",
      "hozon_permission_read",
      "hozon_revision_read",
      "hozon_comment_read",
      "hozon_encrypted_file_record_read",
      "hozon_device_host_read",
      "hozon_sync_snapshot_read",
      "hozon_file_revisions",
      "hozon_files_in_folder",
      "hozon_open_comments",
      "hozon_recent_files",
      "hozon_search_files",
      "hozon_shared_with_me",
      "hozon_starred_files",
      "hozon_subfolders",
      "hozon_trashed_files",
      "hozon_get_state",
    ],
    binding: "in-process",
    kinds: ["Note"]
  },
  {
    id: "network.awai.fairu",
    title: "Fairu",
    ownerRepo: "network-awai/app-fairu",
    tauri: [
      {
        repo: "network-awai/app-fairu",
        path: "src-tauri/tauri.conf.json",
        revision: "44fa38b2dddc4222364923e7f78c5e365acb23ff"
      },
    ],
    apk: [],
    screens: ["ui://network.awai.fairu/app"],
    actions: [
      "fairu_copy_entry",
      "fairu_create_folder",
      "fairu_deactivate_source_provider",
      "fairu_delete_entry",
      "fairu_delete_folder",
      "fairu_eject_volume",
      "fairu_grant_folder_access",
      "fairu_index_entry",
      "fairu_link_entry_to_hozon_file",
      "fairu_mount_volume",
      "fairu_move_entry",
      "fairu_register_source_provider",
      "fairu_rename_entry",
      "fairu_rename_folder",
      "fairu_restore_entry",
      "fairu_restore_folder",
      "fairu_revoke_grant",
      "fairu_trash_entry",
      "fairu_trash_folder",
      "fairu_put_state",
    ],
    functions: [
      "fairu_list_entry",
      "fairu_list_folder",
      "fairu_list_grant",
      "fairu_list_source_provider",
      "fairu_list_volume",
      "fairu_run_duplicate_files",
      "fairu_run_large_files",
      "fairu_run_list_folder",
      "fairu_run_list_subfolders",
      "fairu_run_trashed_entries",
      "fairu_get_state",
    ],
    binding: "in-process",
    kinds: ["Entry", "Folder", "Grant", "SourceProvider", "Volume"]
  },
  {
    id: "network.awai.gaka",
    title: "Gaka",
    ownerRepo: "network-awai/app-gaka",
    tauri: [
      {
        repo: "network-awai/app-gaka",
        path: "src-tauri/tauri.conf.json",
        revision: "d2f877217f572985788032ba724b48a27abe613b"
      },
    ],
    apk: [
      {
        catalog: "dev-20261217-r115",
        code: 1000,
        sha256: "29df849813a9acdc60b96e03872c01474be5f9d87e592dc9868964ab00d51421",
        signer: "a90ff0c5b71570eb239356bc8bf2d97005f63c6b92924e001e065b5063a2f049"
      },
    ],
    screens: ["ui://network.awai.gaka/workspace"],
    actions: ["ws_gaka_e771be991d_put_state"],
    functions: ["ws_gaka_e771be991d_open", "ws_gaka_e771be991d_get_state"],
    binding: "workspace",
    kinds: [
      "AppBuildArtifact",
      "ImageGenerationJob",
      "MurakumoReadiness",
      "PromptDraft",
      "SavedImageAsset",
      "SemanticOperation",
    ],
    prefix: "ws_gaka_e771be991d"
  },
  {
    id: "network.awai.hozon",
    title: "Hozon",
    ownerRepo: "network-awai/app-hozon",
    tauri: [
      {
        repo: "network-awai/app-hozon",
        path: "tauri/src-tauri/tauri.android.conf.json",
        revision: "5d1887e14bdc07176d7321d304c883d1a763fea6"
      },
    ],
    apk: [
      {
        catalog: "dev-20261217-r115",
        code: 2000,
        sha256: "bb5dd5cb9de713e0eb4b3ef82a4806d70d3bf2f4be1cf22586dd9ee9130ef2d6",
        signer: "2507930b6c21b3c1cd0655527227dba75772096eff85e887bfcce2fb25b49b29"
      },
    ],
    screens: ["ui://network.awai.hozon/workspace"],
    actions: ["ws_hozon_f38209d325_put_state"],
    functions: ["ws_hozon_f38209d325_open", "ws_hozon_f38209d325_get_state"],
    binding: "workspace",
    kinds: ["Note"],
    prefix: "ws_hozon_f38209d325"
  },
  {
    id: "network.awai.itonami.market",
    title: "営 市場情報",
    ownerRepo: "network-awai/app-itonami-market-android",
    tauri: [
      {
        repo: "network-awai/app-itonami-market-android",
        path: "src-tauri/tauri.conf.json",
        revision: "1f38445b64a8c2ee8527bbf799347c33886f317b"
      },
    ],
    apk: [],
    screens: ["ui://network.awai.itonami.market/workspace"],
    actions: ["ws_market_2b7d929b6a_put_state"],
    functions: ["ws_market_2b7d929b6a_open", "ws_market_2b7d929b6a_get_state"],
    binding: "workspace",
    kinds: [
      "DeployGateCheck",
      "DisabledFeatureEntry",
      "KanseiBlockRecord",
      "KotobaConsentGrant",
      "PoolPairDefinition",
      "ProtocolMessage",
    ],
    prefix: "ws_market_2b7d929b6a"
  },
  {
    id: "network.awai.kagitaba",
    title: "Kagitaba",
    ownerRepo: "network-awai/app-kagitaba",
    tauri: [
      {
        repo: "network-awai/app-kagitaba",
        path: "src-tauri/tauri.conf.json",
        revision: "5b0452f8d77bc4606426008a0da193ea8123e93c"
      },
    ],
    apk: [],
    screens: ["ui://network.awai.kagitaba/workspace"],
    actions: ["ws_kagitaba_8b217a1b8d_put_state"],
    functions: ["ws_kagitaba_8b217a1b8d_open", "ws_kagitaba_8b217a1b8d_get_state"],
    binding: "workspace",
    kinds: [
      "KagitabaVault",
      "LedgerAuditEntry",
      "RevealedFieldValue",
      "SecretLeaseRequest",
      "VaultItemField",
      "VaultItemMetadata",
    ],
    prefix: "ws_kagitaba_8b217a1b8d"
  },
  {
    id: "network.awai.kekkai",
    title: "Kekkai",
    ownerRepo: "network-awai/app-kekkai",
    tauri: [
      {
        repo: "network-awai/app-kekkai",
        path: "src-tauri/tauri.conf.json",
        revision: "df230a58c9b47de4ce6dcfcc23e4ec8d138c1df3"
      },
    ],
    apk: [],
    screens: ["ui://network.awai.kekkai/workspace"],
    actions: ["ws_kekkai_e5cd30e908_put_state"],
    functions: ["ws_kekkai_e5cd30e908_open", "ws_kekkai_e5cd30e908_get_state"],
    binding: "workspace",
    kinds: ["EnrollmentRequest", "KekkaiNode", "NetmapSnapshot"],
    prefix: "ws_kekkai_e5cd30e908"
  },
  {
    id: "network.awai.kensaku",
    title: "Kensaku",
    ownerRepo: "network-awai/app-kensaku",
    tauri: [
      {
        repo: "network-awai/app-kensaku",
        path: "src-tauri/tauri.conf.json",
        revision: "66f12dc41b30d1f446c76141678d9eccf16be42d"
      },
      {
        repo: "network-awai/awai-os",
        path: "apps/kensaku/src-tauri/tauri.conf.json",
        revision: "961b7f7e7f1aab3cee5695997e641d339857b173"
      },
    ],
    apk: [],
    screens: ["ui://network.awai.kensaku/app"],
    actions: [
      "kensaku_create_search_query",
      "kensaku_define_search_path",
      "kensaku_delete_search_history",
      "kensaku_index_document",
      "kensaku_update_ranking_signal",
    ],
    functions: [
      "kensaku_document_read",
      "kensaku_ranking_signal_read",
      "kensaku_search_history_read",
      "kensaku_search_index_read",
      "kensaku_search_path_read",
      "kensaku_search_query_read",
    ],
    binding: "in-process",
    kinds: ["Document", "RankingSignal", "SearchHistory", "SearchIndex", "SearchPath", "SearchQuery"]
  },
  {
    id: "network.awai.meiji",
    title: "Awai Meiji",
    ownerRepo: "network-awai/awai-os",
    tauri: [
      {
        repo: "network-awai/awai-os",
        path: "otehon/meiji/src-tauri/tauri.conf.json",
        revision: "961b7f7e7f1aab3cee5695997e641d339857b173"
      },
      {
        repo: "network-awai/cloud-murakumo-usb-installer",
        path: "otehon/meiji/src-tauri/tauri.conf.json",
        revision: "9e1c87912ee7c4fdbbd1047aafe7fff329d3c965"
      },
    ],
    apk: [],
    screens: ["ui://network.awai.meiji/workspace"],
    actions: ["ws_meiji_b7f4293ca2_put_state"],
    functions: ["ws_meiji_b7f4293ca2_open", "ws_meiji_b7f4293ca2_get_state"],
    binding: "workspace",
    kinds: ["Note"],
    prefix: "ws_meiji_b7f4293ca2"
  },
  {
    id: "network.awai.memo",
    title: "Memo",
    ownerRepo: "network-awai/app-memo",
    tauri: [
      {
        repo: "network-awai/app-memo",
        path: "ui/src-tauri/tauri.conf.json",
        revision: "833e4ddb04f8641a5ba058eb1053ddc8f6e895d7"
      },
    ],
    apk: [],
    screens: ["ui://network.awai.memo/app"],
    actions: [
      "memo_create_note",
      "memo_update_note",
      "memo_archive_note",
      "memo_share_note",
      "memo_set_reminder",
      "memo_pin_note",
      "memo_put_state",
    ],
    functions: [
      "memo_list_note",
      "memo_list_checklist",
      "memo_list_checklistitem",
      "memo_list_label",
      "memo_list_noteshare",
      "memo_list_reminder",
      "memo_get_state",
    ],
    binding: "in-process",
    kinds: ["Checklist", "ChecklistItem", "Label", "Note", "NoteShare", "Reminder"]
  },
  {
    id: "network.awai.murakumo",
    title: "Murakumo",
    ownerRepo: "network-awai/awai-os",
    tauri: [
      {
        repo: "network-awai/awai-os",
        path: "apps/murakumo/src-tauri/tauri.conf.json",
        revision: "961b7f7e7f1aab3cee5695997e641d339857b173"
      },
      {
        repo: "network-awai/cloud-murakumo-usb-installer",
        path: "apps/murakumo/src-tauri/tauri.conf.json",
        revision: "9e1c87912ee7c4fdbbd1047aafe7fff329d3c965"
      },
    ],
    apk: [],
    screens: ["ui://network.awai.murakumo/workspace"],
    actions: ["ws_murakumo_09ee6dea40_put_state"],
    functions: ["ws_murakumo_09ee6dea40_open", "ws_murakumo_09ee6dea40_get_state"],
    binding: "workspace",
    kinds: ["Note"],
    prefix: "ws_murakumo_09ee6dea40"
  },
  {
    id: "network.awai.murakumo.net",
    title: "Murakumo Net",
    ownerRepo: "network-awai/awai-os",
    tauri: [
      {
        repo: "network-awai/awai-os",
        path: "apps/murakumo-net/src-tauri/tauri.conf.json",
        revision: "961b7f7e7f1aab3cee5695997e641d339857b173"
      },
      {
        repo: "network-awai/cloud-murakumo-usb-installer",
        path: "apps/murakumo-net/src-tauri/tauri.conf.json",
        revision: "9e1c87912ee7c4fdbbd1047aafe7fff329d3c965"
      },
    ],
    apk: [],
    screens: ["ui://network.awai.murakumo.net/workspace"],
    actions: ["ws_net_024665494b_put_state"],
    functions: ["ws_net_024665494b_open", "ws_net_024665494b_get_state"],
    binding: "workspace",
    kinds: ["Note"],
    prefix: "ws_net_024665494b"
  },
  {
    id: "network.awai.ongaku",
    title: "Ongaku",
    ownerRepo: "network-awai/app-ongaku",
    tauri: [
      {
        repo: "network-awai/app-ongaku",
        path: "ui/src-tauri/tauri.conf.json",
        revision: "fd7475664394bba1f9322e026bf5736f1f9e1ebe"
      },
    ],
    apk: [],
    screens: ["ui://network.awai.ongaku/app"],
    actions: [
      "ongaku_register_artist",
      "ongaku_catalog_album",
      "ongaku_create_playlist",
      "ongaku_start_playback_session",
      "ongaku_grant_library_access",
      "ongaku_revoke_library_grant",
      "ongaku_put_state",
    ],
    functions: [
      "ongaku_list_artist",
      "ongaku_list_album",
      "ongaku_list_track",
      "ongaku_list_playlist",
      "ongaku_list_playback_session",
      "ongaku_list_library_grant",
      "ongaku_get_state",
    ],
    binding: "in-process",
    kinds: ["Album", "Artist", "LibraryGrant", "PlaybackSession", "Playlist", "Track"]
  },
  {
    id: "network.awai.otegami",
    title: "Otegami",
    ownerRepo: "network-awai/app-otegami",
    tauri: [
      {
        repo: "network-awai/app-otegami",
        path: "src-tauri/tauri.conf.json",
        revision: "6baf012be4694f47864245d03ce0131051f8538b"
      },
      {
        repo: "network-awai/app-mailer",
        path: "src-tauri/tauri.conf.json",
        revision: "6baf012be4694f47864245d03ce0131051f8538b"
      },
    ],
    apk: [],
    screens: ["ui://network.awai.otegami/app"],
    actions: [
      "otegami_archive_mail_thread",
      "otegami_bind_route_rule_to_component",
      "otegami_create_mail_draft",
      "otegami_create_mail_label",
      "otegami_create_mail_route_rule",
      "otegami_record_otehon_verification_run",
      "otegami_put_state",
    ],
    functions: [
      "otegami_list_mail_binding",
      "otegami_list_mail_draft",
      "otegami_list_mail_label",
      "otegami_list_mail_route_rule",
      "otegami_list_mail_thread",
      "otegami_list_otehon_verification_run",
      "otegami_get_state",
    ],
    binding: "in-process",
    kinds: [
      "MailBinding",
      "MailDraft",
      "MailLabel",
      "MailRouteRule",
      "MailThread",
      "OtehonVerificationRun",
    ]
  },
  {
    id: "network.awai.physai",
    title: "Physical AI",
    ownerRepo: "network-awai/app-itonami-physai",
    tauri: [
      {
        repo: "network-awai/app-itonami-physai",
        path: "src-tauri/tauri.conf.json",
        revision: "e59b3c02e5314d8494098c130f32e3d83b02c6c4"
      },
    ],
    apk: [],
    screens: ["ui://network.awai.physai/workspace"],
    actions: ["ws_physai_077d09d09e_put_state"],
    functions: ["ws_physai_077d09d09e_open", "ws_physai_077d09d09e_get_state"],
    binding: "workspace",
    kinds: [
      "DeviceRecomputation",
      "EvidenceArtifact",
      "ItonamiVertical",
      "PhysicalAiCandidate",
      "PhysicsSpec",
      "ProbeRecord",
    ],
    prefix: "ws_physai_077d09d09e"
  },
  {
    id: "network.awai.renrakusaki",
    title: "Renrakusaki",
    ownerRepo: "network-awai/app-renrakusaki",
    tauri: [
      {
        repo: "network-awai/app-renrakusaki",
        path: "src-tauri/tauri.conf.json",
        revision: "9371a2c89c1dd4353eb97209127029d4e24f67d0"
      },
    ],
    apk: [],
    screens: ["ui://network.awai.renrakusaki/app"],
    actions: [
      "renrakusaki_create_contact_identity",
      "renrakusaki_update_contact_identity",
      "renrakusaki_grant_transmission_consent",
      "renrakusaki_revoke_transmission_consent",
      "renrakusaki_share_contact_identity",
      "renrakusaki_revoke_contact_share",
      "renrakusaki_put_state",
    ],
    functions: [
      "renrakusaki_list_contact_identity",
      "renrakusaki_list_organization",
      "renrakusaki_list_contact_group",
      "renrakusaki_list_transmission_consent",
      "renrakusaki_list_follow_relationship",
      "renrakusaki_list_contact_share",
      "renrakusaki_get_state",
    ],
    binding: "in-process",
    kinds: [
      "ContactGroup",
      "ContactIdentity",
      "ContactShare",
      "FollowRelationship",
      "Organization",
      "TransmissionConsent",
    ]
  },
  {
    id: "network.awai.shashin",
    title: "Shashin",
    ownerRepo: "network-awai/app-shashin",
    tauri: [
      {
        repo: "network-awai/app-shashin",
        path: "src-tauri/tauri.conf.json",
        revision: "ba2c5d1d95dc3a009311832938b4c1acbdef8827"
      },
    ],
    apk: [],
    screens: ["ui://network.awai.shashin/app"],
    actions: [
      "shashin_add_photo_to_album",
      "shashin_apply_edit",
      "shashin_correct_capture_date",
      "shashin_create_album",
      "shashin_create_face_group",
      "shashin_delete_album",
      "shashin_delete_photo",
      "shashin_extract_photo_metadata",
      "shashin_favorite_photo",
      "shashin_flag_fallback_date",
      "shashin_hide_face_group",
      "shashin_import_photo",
      "shashin_link_face_group_to_person",
      "shashin_remove_photo_from_album",
      "shashin_rename_album",
      "shashin_restore_photo",
      "shashin_revert_edit",
      "shashin_revoke_share",
      "shashin_set_album_cover",
      "shashin_share_album",
      "shashin_share_photo",
      "shashin_tag_face",
      "shashin_trash_photo",
      "shashin_unfavorite_photo",
      "shashin_untag_face",
      "shashin_put_state",
    ],
    functions: [
      "shashin_list_album",
      "shashin_list_album_item",
      "shashin_list_edit",
      "shashin_list_face_group",
      "shashin_list_face_tag",
      "shashin_list_photo",
      "shashin_list_photo_metadata",
      "shashin_list_share",
      "shashin_album_contents",
      "shashin_favorite_photos",
      "shashin_photos_by_date_range",
      "shashin_photos_of_contact",
      "shashin_photos_of_person",
      "shashin_trashed_photos",
      "shashin_get_state",
    ],
    binding: "in-process",
    kinds: ["Album", "AlbumItem", "Edit", "FaceGroup", "FaceTag", "Photo", "PhotoMetadata", "Share"]
  },
  {
    id: "network.awai.soshiki",
    title: "Soshiki",
    ownerRepo: "network-awai/app-soshiki",
    tauri: [
      {
        repo: "network-awai/app-soshiki",
        path: "src-tauri/tauri.conf.json",
        revision: "ff4436b8645ed79a908c489e752356300d71893b"
      },
    ],
    apk: [],
    screens: ["ui://network.awai.soshiki/workspace"],
    actions: ["ws_soshiki_e37ebf633a_put_state"],
    functions: ["ws_soshiki_e37ebf633a_open", "ws_soshiki_e37ebf633a_get_state"],
    binding: "workspace",
    kinds: [
      "SoshikiBotProfile",
      "SoshikiCircle",
      "SoshikiFillRecord",
      "SoshikiProposal",
      "SoshikiRole",
    ],
    prefix: "ws_soshiki_e37ebf633a"
  },
  {
    id: "network.awai.suji",
    title: "Suji",
    ownerRepo: "network-awai/app-itonami-suji",
    tauri: [
      {
        repo: "network-awai/app-itonami-suji",
        path: "android/src-tauri/tauri.conf.json",
        revision: "45d71c9e717b803c5e6d4fcaf1b41836e8c9a71b"
      },
    ],
    apk: [],
    screens: ["ui://network.awai.suji/workspace"],
    actions: ["ws_suji_4db3d5fd54_put_state"],
    functions: ["ws_suji_4db3d5fd54_open", "ws_suji_4db3d5fd54_get_state"],
    binding: "workspace",
    kinds: ["Note"],
    prefix: "ws_suji_4db3d5fd54"
  },
  {
    id: "network.awai.tatara",
    title: "Tatara",
    ownerRepo: "network-awai/app-tatara",
    tauri: [
      {
        repo: "network-awai/app-tatara",
        path: "apps/tatara/src-tauri/tauri.conf.json",
        revision: "1eadd168efe3e7781cbd11f9262e1768ceb3e52a"
      },
    ],
    apk: [],
    screens: ["ui://network.awai.tatara/workspace"],
    actions: ["ws_tatara_9657d9aafd_put_state"],
    functions: ["ws_tatara_9657d9aafd_open", "ws_tatara_9657d9aafd_get_state"],
    binding: "workspace",
    kinds: ["Note"],
    prefix: "ws_tatara_9657d9aafd"
  },
  {
    id: "network.awai.worlddynamics",
    title: "World Dynamics",
    ownerRepo: "network-awai/app-world-dynamics",
    tauri: [
      {
        repo: "network-awai/app-world-dynamics",
        path: "src-tauri/tauri.conf.json",
        revision: "e193c1dfb29df36e8865a5b7a7f5707d9a1ff4e9"
      },
    ],
    apk: [],
    screens: ["ui://network.awai.worlddynamics/workspace"],
    actions: ["ws_worlddynamics_01b031e6b8_put_state"],
    functions: ["ws_worlddynamics_01b031e6b8_open", "ws_worlddynamics_01b031e6b8_get_state"],
    binding: "workspace",
    kinds: [
      "BotProfileBundle",
      "DatasetPin",
      "SourceLedgerCandidate",
      "VerificationRun",
      "WorldDynamicsModel",
    ],
    prefix: "ws_worlddynamics_01b031e6b8"
  },
  {
    id: "network.awai.worldobservatory",
    title: "World Observatory",
    ownerRepo: "network-awai/app-world-observatory",
    tauri: [
      {
        repo: "network-awai/app-world-observatory",
        path: "src-tauri/tauri.conf.json",
        revision: "221750621e985267e0ac21edade482c6bf258620"
      },
    ],
    apk: [],
    screens: ["ui://network.awai.worldobservatory/workspace"],
    actions: ["ws_worldobservatory_c95a8f3f96_put_state"],
    functions: ["ws_worldobservatory_c95a8f3f96_open", "ws_worldobservatory_c95a8f3f96_get_state"],
    binding: "workspace",
    kinds: [
      "ObservatoryProfile",
      "RelationAssertion",
      "RelationDatasetVersion",
      "RelationEntity",
      "RelationSource",
      "VerificationReceipt",
    ],
    prefix: "ws_worldobservatory_c95a8f3f96"
  },
  {
    id: "network.awai.yataverse",
    title: "Yataverse",
    ownerRepo: "network-awai/app-itonami-yataverse",
    tauri: [
      {
        repo: "network-awai/app-itonami-yataverse",
        path: "app/src-tauri/tauri.conf.json",
        revision: "6d5264a8d818614b5025504ca6ef80fd9076a6a0"
      },
    ],
    apk: [],
    screens: ["ui://network.awai.yataverse/workspace"],
    actions: ["ws_yataverse_8e9d75a6cf_put_state"],
    functions: ["ws_yataverse_8e9d75a6cf_open", "ws_yataverse_8e9d75a6cf_get_state"],
    binding: "workspace",
    kinds: ["Note"],
    prefix: "ws_yataverse_8e9d75a6cf"
  },
  {
    id: "network.awai.yoro",
    title: "Yoro",
    ownerRepo: "network-awai/app-yoro",
    tauri: [
      {
        repo: "network-awai/app-yoro",
        path: "ui/src-tauri/tauri.conf.json",
        revision: "5e6d9b78430269aa40935cf708780f87ae619963"
      },
    ],
    apk: [],
    screens: ["ui://network.awai.yoro/app"],
    actions: [
      "yoro_create_space",
      "yoro_post_message",
      "yoro_edit_message",
      "yoro_archive_space",
      "yoro_add_reaction",
      "yoro_start_thread",
      "yoro_put_state",
    ],
    functions: [
      "yoro_list_space",
      "yoro_list_member",
      "yoro_list_message",
      "yoro_list_thread",
      "yoro_list_mention",
      "yoro_list_reaction",
      "yoro_get_state",
    ],
    binding: "in-process",
    kinds: ["Member", "Mention", "Message", "Reaction", "Space", "Thread"]
  },
  {
    id: "network.awai.yotei",
    title: "Yotei",
    ownerRepo: "network-awai/app-yotei",
    tauri: [
      {
        repo: "network-awai/app-yotei",
        path: "src-tauri/tauri.android.conf.json",
        revision: "7939149a1ad6315c6f52e10600087c0737e6e2f8"
      },
    ],
    apk: [
      {
        catalog: "dev-20261217-r115",
        code: 3000,
        sha256: "2127f38f613ea96cf3002cfc561a1791ea33e429fc396085619767ec1e6f5b8d",
        signer: "2507930b6c21b3c1cd0655527227dba75772096eff85e887bfcce2fb25b49b29"
      },
    ],
    screens: ["ui://network.awai.yotei/app"],
    actions: [
      "yotei_add_calendar_attendee",
      "yotei_add_event",
      "yotei_assign_calendar_resource",
      "yotei_check_event_overlap",
      "yotei_confirm_schedule_proposal",
      "yotei_create_calendar",
      "yotei_delete_calendar",
      "yotei_delete_calendar_share",
      "yotei_delete_event",
      "yotei_delete_overlap_check",
      "yotei_delete_recurrence_rule",
      "yotei_delete_reminder_rule",
      "yotei_propose_schedule_change",
      "yotei_release_calendar_resource",
      "yotei_remove_calendar_attendee",
      "yotei_respond_to_invitation",
      "yotei_revoke_calendar_share",
      "yotei_set_recurrence_rule",
      "yotei_set_reminder_rule",
      "yotei_share_calendar",
      "yotei_update_calendar",
      "yotei_update_calendar_attendee",
      "yotei_update_calendar_event",
      "yotei_update_calendar_resource",
      "yotei_update_calendar_share",
      "yotei_update_recurrence_rule",
      "yotei_withdraw_schedule_proposal",
      "yotei_put_state",
    ],
    functions: [
      "yotei_calendar_attendee_list",
      "yotei_calendar_list",
      "yotei_calendar_resource_list",
      "yotei_calendar_share_list",
      "yotei_list_events",
      "yotei_overlap_check_list",
      "yotei_recurrence_rule_list",
      "yotei_reminder_rule_list",
      "yotei_run_calendar_list",
      "yotei_run_conflicts",
      "yotei_run_events_in_range",
      "yotei_run_free_busy",
      "yotei_run_pending_invitations",
      "yotei_schedule_proposal_list",
      "yotei_get_state",
    ],
    binding: "in-process",
    kinds: [
      "Calendar",
      "CalendarAttendee",
      "CalendarEvent",
      "CalendarResource",
      "CalendarShare",
      "OverlapCheck",
      "RecurrenceRule",
      "ReminderRule",
      "ScheduleProposal",
    ]
  },
  {
    id: "network.itonami.abaki",
    title: "Abaki",
    ownerRepo: "network-awai/app-itonami-abaki",
    tauri: [
      {
        repo: "network-awai/app-itonami-abaki",
        path: "app/src-tauri/tauri.conf.json",
        revision: "27d20dd220efcc1b6322fa356a6a1745029c92d7"
      },
    ],
    apk: [],
    screens: ["ui://network.itonami.abaki/workspace"],
    actions: ["ws_abaki_51f4a0323a_put_state"],
    functions: ["ws_abaki_51f4a0323a_open", "ws_abaki_51f4a0323a_get_state"],
    binding: "workspace",
    kinds: ["Note"],
    prefix: "ws_abaki_51f4a0323a"
  },
  {
    id: "network.itonami.animeka",
    title: "Animeka",
    ownerRepo: null,
    tauri: [],
    apk: [
      {
        catalog: "dev-20261217-r115",
        code: 1000,
        sha256: "ab1398625a682e256cbcf4c129cc3d0624eb3cea50b7df6be410c7f3280899ef",
        signer: "a90ff0c5b71570eb239356bc8bf2d97005f63c6b92924e001e065b5063a2f049"
      },
    ],
    screens: ["ui://network.itonami.animeka/workspace"],
    actions: ["ws_animeka_7319469e09_put_state"],
    functions: ["ws_animeka_7319469e09_open", "ws_animeka_7319469e09_get_state"],
    binding: "workspace",
    kinds: ["Note"],
    prefix: "ws_animeka_7319469e09"
  },
  {
    id: "network.itonami.app",
    title: "Itonami",
    ownerRepo: "cloud-itonami/itonami",
    tauri: [
      {
        repo: "cloud-itonami/itonami",
        path: "src-tauri/tauri.conf.json",
        revision: null
      },
      {
        repo: "network-awai/cloud-murakumo-usb-installer",
        path: "apps/itonami/src-tauri/tauri.conf.json",
        revision: "9e1c87912ee7c4fdbbd1047aafe7fff329d3c965"
      },
    ],
    apk: [
      {
        catalog: "dev-20261217-r115",
        code: 1002,
        sha256: "b1a5f7f73a0bc37dfdf924e92889136670feac1772ce02e8ddc4b76e87771dab",
        signer: "2507930b6c21b3c1cd0655527227dba75772096eff85e887bfcce2fb25b49b29"
      },
    ],
    screens: ["ui://network.itonami.app/app"],
    actions: ["itonami_set_pin", "itonami_put_workspace", "itonami_merge_sync"],
    functions: [
      "itonami_list_applications",
      "itonami_get_state",
      "itonami_get_workspace",
      "itonami_export_sync",
    ],
    binding: "host",
    kinds: ["Note"]
  },
  {
    id: "network.itonami.bengoshi",
    title: "Bengoshi",
    ownerRepo: "network-awai/awai-os",
    tauri: [
      {
        repo: "network-awai/awai-os",
        path: "apps/bengoshi/src-tauri/tauri.conf.json",
        revision: "961b7f7e7f1aab3cee5695997e641d339857b173"
      },
      {
        repo: "network-awai/cloud-murakumo-usb-installer",
        path: "apps/bengoshi/src-tauri/tauri.conf.json",
        revision: "9e1c87912ee7c4fdbbd1047aafe7fff329d3c965"
      },
    ],
    apk: [],
    screens: ["ui://network.itonami.bengoshi/workspace"],
    actions: ["ws_bengoshi_23e9241c2b_put_state"],
    functions: ["ws_bengoshi_23e9241c2b_open", "ws_bengoshi_23e9241c2b_get_state"],
    binding: "workspace",
    kinds: ["Note"],
    prefix: "ws_bengoshi_23e9241c2b"
  },
  {
    id: "network.itonami.browser",
    title: "Awai Browser",
    ownerRepo: "cloud-itonami/app-itonami-browser",
    tauri: [
      {
        repo: "cloud-itonami/app-itonami-browser",
        path: "src-tauri/tauri.conf.json",
        revision: "5771cc1eedb07df47ea929cbc4f80c07e4f8f672"
      },
      {
        repo: "network-awai/app-itonami-browser",
        path: "src-tauri/tauri.conf.json",
        revision: "5771cc1eedb07df47ea929cbc4f80c07e4f8f672"
      },
    ],
    apk: [],
    screens: ["ui://network.itonami.browser/workspace"],
    actions: ["ws_browser_f6055a9523_put_state"],
    functions: ["ws_browser_f6055a9523_open", "ws_browser_f6055a9523_get_state"],
    binding: "workspace",
    kinds: ["Note"],
    prefix: "ws_browser_f6055a9523"
  },
  {
    id: "network.itonami.datacontribution",
    title: "Data Contributions",
    ownerRepo: "network-awai/awai-os",
    tauri: [
      {
        repo: "network-awai/awai-os",
        path: "apps/data-contribution/src-tauri/tauri.conf.json",
        revision: "961b7f7e7f1aab3cee5695997e641d339857b173"
      },
      {
        repo: "network-awai/cloud-murakumo-usb-installer",
        path: "apps/data-contribution/src-tauri/tauri.conf.json",
        revision: "9e1c87912ee7c4fdbbd1047aafe7fff329d3c965"
      },
    ],
    apk: [],
    screens: ["ui://network.itonami.datacontribution/workspace"],
    actions: ["ws_datacontribution_8216a0595a_put_state"],
    functions: ["ws_datacontribution_8216a0595a_open", "ws_datacontribution_8216a0595a_get_state"],
    binding: "workspace",
    kinds: ["Note"],
    prefix: "ws_datacontribution_8216a0595a"
  },
  {
    id: "network.itonami.deai",
    title: "deai",
    ownerRepo: "network-awai/app-deai",
    tauri: [
      {
        repo: "network-awai/app-deai",
        path: "awai/src-tauri/tauri.conf.json",
        revision: "b3f5ec668101e770e1759dd1429c32233ca7f330"
      },
      {
        repo: "network-awai/deai",
        path: "awai/src-tauri/tauri.conf.json",
        revision: "b3f5ec668101e770e1759dd1429c32233ca7f330"
      },
    ],
    apk: [
      {
        catalog: "dev-20261217-r115",
        code: 1000,
        sha256: "c34527953fe95ddfe1c43c061b39be9b15db9a653116146942d4ed07cb50cffe",
        signer: "2507930b6c21b3c1cd0655527227dba75772096eff85e887bfcce2fb25b49b29"
      },
    ],
    screens: ["ui://network.itonami.deai/workspace"],
    actions: ["ws_deai_97ecc5a871_put_state"],
    functions: ["ws_deai_97ecc5a871_open", "ws_deai_97ecc5a871_get_state"],
    binding: "workspace",
    kinds: ["Note"],
    prefix: "ws_deai_97ecc5a871"
  },
  {
    id: "network.itonami.dougaka",
    title: "Dougaka Studio",
    ownerRepo: "cloud-itonami/app-itonami-dougaka",
    tauri: [
      {
        repo: "cloud-itonami/app-itonami-dougaka",
        path: "app/src-tauri/tauri.conf.json",
        revision: "05927bd3d2b2968351c7991121993fb41f12f94d"
      },
    ],
    apk: [
      {
        catalog: "dev-20261217-r115",
        code: 1000,
        sha256: "0d5a08ac015140085b88e7e76145a08d5e0fc94cc42c16fd2c0ae22006379f73",
        signer: "a90ff0c5b71570eb239356bc8bf2d97005f63c6b92924e001e065b5063a2f049"
      },
    ],
    screens: ["ui://network.itonami.dougaka/workspace"],
    actions: ["ws_dougaka_218ad23a3f_put_state"],
    functions: ["ws_dougaka_218ad23a3f_open", "ws_dougaka_218ad23a3f_get_state"],
    binding: "workspace",
    kinds: ["Note"],
    prefix: "ws_dougaka_218ad23a3f"
  },
  {
    id: "network.itonami.explorer",
    title: "Explorer",
    ownerRepo: "network-awai/app-itonami-explorer",
    tauri: [
      {
        repo: "network-awai/app-itonami-explorer",
        path: "src-tauri/tauri.conf.json",
        revision: "8318ab95fce9ffcbcad25707c7f1c7d3795398a3"
      },
    ],
    apk: [],
    screens: ["ui://network.itonami.explorer/workspace"],
    actions: [
      "ws_explorer_3ef70517d5_put_state",
      "ws_explorer_3ef70517d5_run_importLog",
      "ws_explorer_3ef70517d5_run_verifyLog",
      "ws_explorer_3ef70517d5_run_listEntities",
      "ws_explorer_3ef70517d5_run_browseEntity",
      "ws_explorer_3ef70517d5_run_queryDatoms",
      "ws_explorer_3ef70517d5_run_listLogs",
    ],
    functions: [
      "ws_explorer_3ef70517d5_open",
      "ws_explorer_3ef70517d5_get_state",
      "ws_explorer_3ef70517d5_read_records",
    ],
    binding: "workspace",
    kinds: [
      "AttributeQuery",
      "ChainVerification",
      "Datom",
      "DatomLog",
      "DatomTransaction",
      "ExplorerEntity",
    ],
    prefix: "ws_explorer_3ef70517d5"
  },
  {
    id: "network.itonami.gameka",
    title: "Gameka Studio",
    ownerRepo: null,
    tauri: [],
    apk: [
      {
        catalog: "dev-20261217-r115",
        code: 1000,
        sha256: "98cc34e8e4bdee8861319e2dac34dccd6f89da2ed5c8b68fabaa2ae2272837b9",
        signer: "a90ff0c5b71570eb239356bc8bf2d97005f63c6b92924e001e065b5063a2f049"
      },
    ],
    screens: ["ui://network.itonami.gameka/workspace"],
    actions: ["ws_gameka_93e146991e_put_state"],
    functions: ["ws_gameka_93e146991e_open", "ws_gameka_93e146991e_get_state"],
    binding: "workspace",
    kinds: ["Note"],
    prefix: "ws_gameka_93e146991e"
  },
  {
    id: "network.itonami.globalcollectiondashboard",
    title: "収集状況ダッシュボード",
    ownerRepo: "cloud-itonami/app-itonami-global-collection-dashboard",
    tauri: [
      {
        repo: "cloud-itonami/app-itonami-global-collection-dashboard",
        path: "app/src-tauri/tauri.conf.json",
        revision: "ea1d56b90c1405118602ca07a141f64769d8711f"
      },
    ],
    apk: [],
    screens: ["ui://network.itonami.globalcollectiondashboard/workspace"],
    actions: ["ws_globalcollectiondashboar_7fe07b60d5_put_state"],
    functions: [
      "ws_globalcollectiondashboar_7fe07b60d5_open",
      "ws_globalcollectiondashboar_7fe07b60d5_get_state",
    ],
    binding: "workspace",
    kinds: ["Note"],
    prefix: "ws_globalcollectiondashboar_7fe07b60d5"
  },
  {
    id: "network.itonami.hakkou",
    title: "Hakkou",
    ownerRepo: "network-awai/app-itonami-hakkou",
    tauri: [
      {
        repo: "network-awai/app-itonami-hakkou",
        path: "src-tauri/tauri.conf.json",
        revision: "3802ceaf1e79e4a5b41d44d737558dc2e672c269"
      },
    ],
    apk: [],
    screens: ["ui://network.itonami.hakkou/workspace"],
    actions: [
      "ws_hakkou_0e7d028715_put_state",
      "ws_hakkou_0e7d028715_run_registerBatch",
      "ws_hakkou_0e7d028715_run_getBatch",
      "ws_hakkou_0e7d028715_run_listBatches",
      "ws_hakkou_0e7d028715_run_updateFermentStatus",
      "ws_hakkou_0e7d028715_run_startFerment",
      "ws_hakkou_0e7d028715_run_getFerment",
    ],
    functions: [
      "ws_hakkou_0e7d028715_open",
      "ws_hakkou_0e7d028715_get_state",
      "ws_hakkou_0e7d028715_read_records",
    ],
    binding: "workspace",
    kinds: [
      "FermentRun",
      "FermentationAuditTrail",
      "FermentationBatch",
      "HakkouCharterGate",
      "HakkouGateReceipt",
      "VascularFlowLink",
    ],
    prefix: "ws_hakkou_0e7d028715"
  },
  {
    id: "network.itonami.hibiki",
    title: "Hibiki",
    ownerRepo: "network-awai/app-itonami-hibiki",
    tauri: [
      {
        repo: "network-awai/app-itonami-hibiki",
        path: "app/src-tauri/tauri.conf.json",
        revision: "f63b4ea23168d53abe5f02ca272afdaf1665238e"
      },
    ],
    apk: [],
    screens: ["ui://network.itonami.hibiki/workspace"],
    actions: ["ws_hibiki_477845378c_put_state"],
    functions: ["ws_hibiki_477845378c_open", "ws_hibiki_477845378c_get_state"],
    binding: "workspace",
    kinds: ["Note"],
    prefix: "ws_hibiki_477845378c"
  },
  {
    id: "network.itonami.hiramekietz",
    title: "Hirameki (etz)",
    ownerRepo: "network-awai/app-itonami-hirameki-etz",
    tauri: [
      {
        repo: "network-awai/app-itonami-hirameki-etz",
        path: "app/src-tauri/tauri.conf.json",
        revision: "6b9138db271b1e74b15f8e1af1e4dea7292d474b"
      },
    ],
    apk: [],
    screens: ["ui://network.itonami.hiramekietz/workspace"],
    actions: ["ws_hiramekietz_307d4430a6_put_state"],
    functions: ["ws_hiramekietz_307d4430a6_open", "ws_hiramekietz_307d4430a6_get_state"],
    binding: "workspace",
    kinds: ["Note"],
    prefix: "ws_hiramekietz_307d4430a6"
  },
  {
    id: "network.itonami.hiring",
    title: "Hiring",
    ownerRepo: "network-awai/app-itonami-hiring",
    tauri: [
      {
        repo: "network-awai/app-itonami-hiring",
        path: "src-tauri/tauri.conf.json",
        revision: "5de61efd446d3312d0baaf9c331f534acb1f83ee"
      },
    ],
    apk: [
      {
        catalog: "dev-20261217-r115",
        code: 1001,
        sha256: "2003428177fedbf812a45ece64f3062e42bd5051a1c944e84126aeef28c0e5d4",
        signer: "2507930b6c21b3c1cd0655527227dba75772096eff85e887bfcce2fb25b49b29"
      },
    ],
    screens: ["ui://network.itonami.hiring/workspace"],
    actions: ["ws_hiring_072ebcfe4a_put_state"],
    functions: ["ws_hiring_072ebcfe4a_open", "ws_hiring_072ebcfe4a_get_state"],
    binding: "workspace",
    kinds: [
      "BlockedBotRecord",
      "DraftCheck",
      "ExportedText",
      "HiringDraftBundle",
      "RecruitApplication",
      "ReviewDecision",
    ],
    prefix: "ws_hiring_072ebcfe4a"
  },
  {
    id: "network.itonami.horei",
    title: "Horei",
    ownerRepo: "network-awai/awai-os",
    tauri: [
      {
        repo: "network-awai/awai-os",
        path: "apps/horei/src-tauri/tauri.conf.json",
        revision: "961b7f7e7f1aab3cee5695997e641d339857b173"
      },
      {
        repo: "network-awai/cloud-murakumo-usb-installer",
        path: "apps/horei/src-tauri/tauri.conf.json",
        revision: "9e1c87912ee7c4fdbbd1047aafe7fff329d3c965"
      },
    ],
    apk: [],
    screens: ["ui://network.itonami.horei/workspace"],
    actions: ["ws_horei_4756baf38a_put_state"],
    functions: ["ws_horei_4756baf38a_open", "ws_horei_4756baf38a_get_state"],
    binding: "workspace",
    kinds: ["Note"],
    prefix: "ws_horei_4756baf38a"
  },
  {
    id: "network.itonami.icc",
    title: "OpenICC",
    ownerRepo: "network-awai/app-itonami-icc",
    tauri: [
      {
        repo: "network-awai/app-itonami-icc",
        path: "app/src-tauri/tauri.conf.json",
        revision: "d76729cbe8ad85f20ad6e66a176a2fb9841ba358"
      },
    ],
    apk: [],
    screens: ["ui://network.itonami.icc/workspace"],
    actions: ["ws_icc_c978a762b5_put_state"],
    functions: ["ws_icc_c978a762b5_open", "ws_icc_c978a762b5_get_state"],
    binding: "workspace",
    kinds: ["Note"],
    prefix: "ws_icc_c978a762b5"
  },
  {
    id: "network.itonami.isco2423",
    title: "Community Careers Practice",
    ownerRepo: "cloud-itonami/app-itonami-cloud-itonami-isco-2423",
    tauri: [
      {
        repo: "cloud-itonami/app-itonami-cloud-itonami-isco-2423",
        path: "app/src-tauri/tauri.conf.json",
        revision: "a0dcf9fe6530bc39b85dae0f13a24e6f0b4847e9"
      },
    ],
    apk: [],
    screens: ["ui://network.itonami.isco2423/workspace"],
    actions: ["ws_isco2423_f1406695f6_put_state"],
    functions: ["ws_isco2423_f1406695f6_open", "ws_isco2423_f1406695f6_get_state"],
    binding: "workspace",
    kinds: ["Note"],
    prefix: "ws_isco2423_f1406695f6"
  },
  {
    id: "network.itonami.isco2641",
    title: "Independent Writing Practice",
    ownerRepo: null,
    tauri: [],
    apk: [
      {
        catalog: "dev-20261217-r115",
        code: 1000,
        sha256: "e50b41fe057f5067b276c529fc752939a8ed1c7a8f68baddfd5fb8114c179675",
        signer: "a90ff0c5b71570eb239356bc8bf2d97005f63c6b92924e001e065b5063a2f049"
      },
    ],
    screens: ["ui://network.itonami.isco2641/workspace"],
    actions: ["ws_isco2641_eb9e1daebf_put_state"],
    functions: ["ws_isco2641_eb9e1daebf_open", "ws_isco2641_eb9e1daebf_get_state"],
    binding: "workspace",
    kinds: ["Note"],
    prefix: "ws_isco2641_eb9e1daebf"
  },
  {
    id: "network.itonami.isco3333",
    title: "Independent Employment Placement Coordination Practice",
    ownerRepo: "cloud-itonami/app-itonami-cloud-itonami-isco-3333",
    tauri: [
      {
        repo: "cloud-itonami/app-itonami-cloud-itonami-isco-3333",
        path: "app/src-tauri/tauri.conf.json",
        revision: "9bcb36bdfb176c265f5e074388d4eac1190a450f"
      },
    ],
    apk: [],
    screens: ["ui://network.itonami.isco3333/workspace"],
    actions: ["ws_isco3333_536fd7ec75_put_state"],
    functions: ["ws_isco3333_536fd7ec75_open", "ws_isco3333_536fd7ec75_get_state"],
    binding: "workspace",
    kinds: ["Note"],
    prefix: "ws_isco3333_536fd7ec75"
  },
  {
    id: "network.itonami.isekai",
    title: "Isekai Fork",
    ownerRepo: "network-awai/awai-os",
    tauri: [
      {
        repo: "network-awai/awai-os",
        path: "apps/isekai/src-tauri/tauri.conf.json",
        revision: "961b7f7e7f1aab3cee5695997e641d339857b173"
      },
      {
        repo: "network-awai/cloud-murakumo-usb-installer",
        path: "apps/isekai/src-tauri/tauri.conf.json",
        revision: "9e1c87912ee7c4fdbbd1047aafe7fff329d3c965"
      },
    ],
    apk: [],
    screens: ["ui://network.itonami.isekai/workspace"],
    actions: ["ws_isekai_de502091b6_put_state"],
    functions: ["ws_isekai_de502091b6_open", "ws_isekai_de502091b6_get_state"],
    binding: "workspace",
    kinds: ["Note"],
    prefix: "ws_isekai_de502091b6"
  },
  {
    id: "network.itonami.isic5820",
    title: "Governed CRM and Subscription-Commerce Pipeline Actor",
    ownerRepo: "cloud-itonami/app-itonami-cloud-itonami-isic-5820",
    tauri: [
      {
        repo: "cloud-itonami/app-itonami-cloud-itonami-isic-5820",
        path: "app/src-tauri/tauri.conf.json",
        revision: "30cc5f460d266d6809c9e11125dbadcbc62ca0ec"
      },
    ],
    apk: [],
    screens: ["ui://network.itonami.isic5820/workspace"],
    actions: ["ws_isic5820_b199eb63eb_put_state"],
    functions: ["ws_isic5820_b199eb63eb_open", "ws_isic5820_b199eb63eb_get_state"],
    binding: "workspace",
    kinds: ["Note"],
    prefix: "ws_isic5820_b199eb63eb"
  },
  {
    id: "network.itonami.isic6202",
    title: "Governed CRM-Integrated Customer-Service Hub Actor",
    ownerRepo: "cloud-itonami/app-itonami-cloud-itonami-isic-6202",
    tauri: [
      {
        repo: "cloud-itonami/app-itonami-cloud-itonami-isic-6202",
        path: "app/src-tauri/tauri.conf.json",
        revision: "efe853d5b9c1291fe2395e50e80178d61350fb65"
      },
    ],
    apk: [],
    screens: ["ui://network.itonami.isic6202/workspace"],
    actions: ["ws_isic6202_3249bde75f_put_state"],
    functions: ["ws_isic6202_3249bde75f_open", "ws_isic6202_3249bde75f_get_state"],
    binding: "workspace",
    kinds: ["Note"],
    prefix: "ws_isic6202_3249bde75f"
  },
  {
    id: "network.itonami.isic6310",
    title: "Governed HR and Talent-Management Actor",
    ownerRepo: "cloud-itonami/app-itonami-cloud-itonami-isic-6310",
    tauri: [
      {
        repo: "cloud-itonami/app-itonami-cloud-itonami-isic-6310",
        path: "app/src-tauri/tauri.conf.json",
        revision: "18523a5f2de298c3d0e335231a39de8a57a782b5"
      },
    ],
    apk: [],
    screens: ["ui://network.itonami.isic6310/workspace"],
    actions: ["ws_isic6310_6e00c3dcd1_put_state"],
    functions: ["ws_isic6310_6e00c3dcd1_open", "ws_isic6310_6e00c3dcd1_get_state"],
    binding: "workspace",
    kinds: ["Note"],
    prefix: "ws_isic6310_6e00c3dcd1"
  },
  {
    id: "network.itonami.isic649",
    title: "Digital Identity Verification (eKYC AML) Actor",
    ownerRepo: "cloud-itonami/app-itonami-cloud-itonami-isic-649",
    tauri: [
      {
        repo: "cloud-itonami/app-itonami-cloud-itonami-isic-649",
        path: "app/src-tauri/tauri.conf.json",
        revision: "085195b9594705c9ff7df954baeb445d32311b73"
      },
    ],
    apk: [],
    screens: ["ui://network.itonami.isic649/workspace"],
    actions: ["ws_isic649_90294fefb0_put_state"],
    functions: ["ws_isic649_90294fefb0_open", "ws_isic649_90294fefb0_get_state"],
    binding: "workspace",
    kinds: ["Note"],
    prefix: "ws_isic649_90294fefb0"
  },
  {
    id: "network.itonami.isic6910legalsupport",
    title: "Governed AI Legal-Document and Procedure Support (jurisdiction-gated, referral-fee-free)",
    ownerRepo: "cloud-itonami/app-itonami-cloud-itonami-isic-6910-legalsupport",
    tauri: [
      {
        repo: "cloud-itonami/app-itonami-cloud-itonami-isic-6910-legalsupport",
        path: "app/src-tauri/tauri.conf.json",
        revision: "f6d39d3b306ebf231633adb7d0eeb366ef4b0cc4"
      },
    ],
    apk: [],
    screens: ["ui://network.itonami.isic6910legalsupport/workspace"],
    actions: ["ws_isic6910legalsupport_a381da1a27_put_state"],
    functions: [
      "ws_isic6910legalsupport_a381da1a27_open",
      "ws_isic6910legalsupport_a381da1a27_get_state",
    ],
    binding: "workspace",
    kinds: ["Note"],
    prefix: "ws_isic6910legalsupport_a381da1a27"
  },
  {
    id: "network.itonami.isic7810",
    title: "Community Employment Agency",
    ownerRepo: "cloud-itonami/app-itonami-cloud-itonami-isic-7810",
    tauri: [
      {
        repo: "cloud-itonami/app-itonami-cloud-itonami-isic-7810",
        path: "app/src-tauri/tauri.conf.json",
        revision: "689728fefc8081bab5af4f29588c3de9cd04b67f"
      },
    ],
    apk: [],
    screens: ["ui://network.itonami.isic7810/workspace"],
    actions: ["ws_isic7810_397211ab82_put_state"],
    functions: ["ws_isic7810_397211ab82_open", "ws_isic7810_397211ab82_get_state"],
    binding: "workspace",
    kinds: ["Note"],
    prefix: "ws_isic7810_397211ab82"
  },
  {
    id: "network.itonami.isic7830",
    title: "Governed Payroll Processing and Administration Actor",
    ownerRepo: "cloud-itonami/app-itonami-cloud-itonami-isic-7830",
    tauri: [
      {
        repo: "cloud-itonami/app-itonami-cloud-itonami-isic-7830",
        path: "app/src-tauri/tauri.conf.json",
        revision: "a7d3b4a6a0a10694a8a71aa555ca13b8aa991ff0"
      },
    ],
    apk: [],
    screens: ["ui://network.itonami.isic7830/workspace"],
    actions: ["ws_isic7830_144170505f_put_state"],
    functions: ["ws_isic7830_144170505f_open", "ws_isic7830_144170505f_get_state"],
    binding: "workspace",
    kinds: ["Note"],
    prefix: "ws_isic7830_144170505f"
  },
  {
    id: "network.itonami.isic8299",
    title: "Governed Virtual-Assistant and BPO Task-Matching Actor",
    ownerRepo: "cloud-itonami/app-itonami-cloud-itonami-isic-8299",
    tauri: [
      {
        repo: "cloud-itonami/app-itonami-cloud-itonami-isic-8299",
        path: "app/src-tauri/tauri.conf.json",
        revision: "14b589fc59a8479e23a16d3f5c6f6d20db056b3f"
      },
    ],
    apk: [],
    screens: ["ui://network.itonami.isic8299/workspace"],
    actions: ["ws_isic8299_4cea08ffa3_put_state"],
    functions: ["ws_isic8299_4cea08ffa3_open", "ws_isic8299_4cea08ffa3_get_state"],
    binding: "workspace",
    kinds: ["Note"],
    prefix: "ws_isic8299_4cea08ffa3"
  },
  {
    id: "network.itonami.isic9499",
    title: "Activities of other membership organizations n.e.c.",
    ownerRepo: "cloud-itonami/app-itonami-cloud-itonami-isic-9499",
    tauri: [
      {
        repo: "cloud-itonami/app-itonami-cloud-itonami-isic-9499",
        path: "app/src-tauri/tauri.conf.json",
        revision: "62e758d44e7ee8ab5ce76a6c28b63859f3eff849"
      },
    ],
    apk: [],
    screens: ["ui://network.itonami.isic9499/workspace"],
    actions: ["ws_isic9499_04c59cb3db_put_state"],
    functions: ["ws_isic9499_04c59cb3db_open", "ws_isic9499_04c59cb3db_get_state"],
    binding: "workspace",
    kinds: ["Note"],
    prefix: "ws_isic9499_04c59cb3db"
  },
  {
    id: "network.itonami.kabi",
    title: "Kabi",
    ownerRepo: "network-awai/app-itonami-kabi",
    tauri: [
      {
        repo: "network-awai/app-itonami-kabi",
        path: "src-tauri/tauri.conf.json",
        revision: "028fc33f37e8cb0273ef0ed6e807818b76c0beb0"
      },
    ],
    apk: [],
    screens: ["ui://network.itonami.kabi/workspace"],
    actions: [
      "ws_kabi_28cd6f18cb_put_state",
      "ws_kabi_28cd6f18cb_run_extendHypha",
      "ws_kabi_28cd6f18cb_run_pruneHypha",
      "ws_kabi_28cd6f18cb_run_fusionProbe",
      "ws_kabi_28cd6f18cb_run_getNetwork",
      "ws_kabi_28cd6f18cb_run_getNutrientFlow",
    ],
    functions: [
      "ws_kabi_28cd6f18cb_open",
      "ws_kabi_28cd6f18cb_get_state",
      "ws_kabi_28cd6f18cb_read_records",
    ],
    binding: "workspace",
    kinds: [
      "FusionProbeRecord",
      "HyphaChannel",
      "KabiCharterGate",
      "KabiGateReceipt",
      "MyceliumNode",
      "NutrientFlowSnapshot",
    ],
    prefix: "ws_kabi_28cd6f18cb"
  },
  {
    id: "network.itonami.kaisha",
    title: "Kaisha",
    ownerRepo: "cloud-itonami/app-itonami-kaisha",
    tauri: [
      {
        repo: "cloud-itonami/app-itonami-kaisha",
        path: "src-tauri/tauri.conf.json",
        revision: "f964867345eb3114abe9de8a747f15de3c4b3398"
      },
      {
        repo: "network-awai/network-awai-apex",
        path: "apps/civic-workspace/android/kaisha/src-tauri/tauri.conf.json",
        revision: "f99eb2689a796f6c7920c2e2ac7dbb79550139e5"
      },
    ],
    apk: [],
    screens: ["ui://network.itonami.kaisha/workspace"],
    actions: ["ws_kaisha_acae9e0e00_put_state"],
    functions: ["ws_kaisha_acae9e0e00_open", "ws_kaisha_acae9e0e00_get_state"],
    binding: "workspace",
    kinds: ["CompanyLedgerSnapshot", "CorporateDecision", "RingiApproval"],
    prefix: "ws_kaisha_acae9e0e00"
  },
  {
    id: "network.itonami.karute",
    title: "Karute",
    ownerRepo: "network-awai/app-itonami-karute",
    tauri: [
      {
        repo: "network-awai/app-itonami-karute",
        path: "src-tauri/tauri.conf.json",
        revision: "e88df9569ffeacb8fdc52dc46eac63dd453f810f"
      },
    ],
    apk: [],
    screens: ["ui://network.itonami.karute/workspace"],
    actions: ["ws_karute_ac3ce1ec0c_put_state"],
    functions: ["ws_karute_ac3ce1ec0c_open", "ws_karute_ac3ce1ec0c_get_state"],
    binding: "workspace",
    kinds: [
      "BillingClaim",
      "BotProfile",
      "PatientRecord",
      "PrescriptionOrder",
      "SoapNote",
      "VitalSignRecord",
    ],
    prefix: "ws_karute_ac3ce1ec0c"
  },
  {
    id: "network.itonami.ki",
    title: "Ki",
    ownerRepo: "network-awai/app-itonami-ki",
    tauri: [
      {
        repo: "network-awai/app-itonami-ki",
        path: "src-tauri/tauri.conf.json",
        revision: "297397a812dab32bd2f91f7df045edfc4a606ca0"
      },
    ],
    apk: [],
    screens: ["ui://network.itonami.ki/workspace"],
    actions: [
      "ws_ki_583da835ab_put_state",
      "ws_ki_583da835ab_run_absorb",
      "ws_ki_583da835ab_run_synthesize",
      "ws_ki_583da835ab_run_bloom",
      "ws_ki_583da835ab_run_ring",
      "ws_ki_583da835ab_run_mapRoute",
      "ws_ki_583da835ab_run_getStatus",
    ],
    functions: ["ws_ki_583da835ab_open", "ws_ki_583da835ab_get_state", "ws_ki_583da835ab_read_records"],
    binding: "workspace",
    kinds: [
      "AbsorbRecord",
      "BloomRecord",
      "KiCharterGate",
      "KiGateReceipt",
      "RingSnapshot",
      "SynthesisRecord",
    ],
    prefix: "ws_ki_583da835ab"
  },
  {
    id: "network.itonami.kinoko",
    title: "Kinoko",
    ownerRepo: "network-awai/app-itonami-kinoko",
    tauri: [
      {
        repo: "network-awai/app-itonami-kinoko",
        path: "src-tauri/tauri.conf.json",
        revision: "1d2ddb52142fe072b5c477138f2f7e9e9fa43648"
      },
    ],
    apk: [],
    screens: ["ui://network.itonami.kinoko/workspace"],
    actions: [
      "ws_kinoko_48ddf826c7_put_state",
      "ws_kinoko_48ddf826c7_run_recordFlow",
      "ws_kinoko_48ddf826c7_run_checkFlowThreshold",
      "ws_kinoko_48ddf826c7_run_formBlock",
      "ws_kinoko_48ddf826c7_run_getBlock",
      "ws_kinoko_48ddf826c7_run_verifyChain",
    ],
    functions: [
      "ws_kinoko_48ddf826c7_open",
      "ws_kinoko_48ddf826c7_get_state",
      "ws_kinoko_48ddf826c7_read_records",
    ],
    binding: "workspace",
    kinds: [
      "ChainVerification",
      "FlowThresholdCheck",
      "KinokoCharterGate",
      "KinokoGateReceipt",
      "NutrientFlow",
      "PonfBlock",
    ],
    prefix: "ws_kinoko_48ddf826c7"
  },
  {
    id: "network.itonami.kiyome",
    title: "Kiyome",
    ownerRepo: "network-awai/app-itonami-kiyome",
    tauri: [
      {
        repo: "network-awai/app-itonami-kiyome",
        path: "src-tauri/tauri.conf.json",
        revision: "539dc34c1eb0ee76ce23c6c4c12b1bb468896b27"
      },
    ],
    apk: [],
    screens: ["ui://network.itonami.kiyome/workspace"],
    actions: [
      "ws_kiyome_8c28591c7c_put_state",
      "ws_kiyome_8c28591c7c_run_submitClearance",
      "ws_kiyome_8c28591c7c_run_listClearances",
      "ws_kiyome_8c28591c7c_run_approveClearance",
      "ws_kiyome_8c28591c7c_run_rejectClearance",
      "ws_kiyome_8c28591c7c_run_createAuditLog",
      "ws_kiyome_8c28591c7c_run_listAuditLogs",
      "ws_kiyome_8c28591c7c_run_getComplianceStatus",
      "ws_kiyome_8c28591c7c_run_runPurification",
    ],
    functions: [
      "ws_kiyome_8c28591c7c_open",
      "ws_kiyome_8c28591c7c_get_state",
      "ws_kiyome_8c28591c7c_read_records",
    ],
    binding: "workspace",
    kinds: [
      "ComplianceAuditLog",
      "ComplianceClearance",
      "ComplianceStatusSnapshot",
      "KiyomeCharterGate",
      "KiyomeGateReceipt",
      "PurificationRun",
    ],
    prefix: "ws_kiyome_8c28591c7c"
  },
  {
    id: "network.itonami.kobo",
    title: "Kobo",
    ownerRepo: "network-awai/app-itonami-kobo",
    tauri: [
      {
        repo: "network-awai/app-itonami-kobo",
        path: "src-tauri/tauri.conf.json",
        revision: "411e4ae8cd61d1f6209f3c411c43ba017532b33f"
      },
    ],
    apk: [],
    screens: ["ui://network.itonami.kobo/workspace"],
    actions: [
      "ws_kobo_60c26b5ca7_put_state",
      "ws_kobo_60c26b5ca7_run_spawnAgent",
      "ws_kobo_60c26b5ca7_run_budAgent",
      "ws_kobo_60c26b5ca7_run_sporulate",
      "ws_kobo_60c26b5ca7_run_ferment",
      "ws_kobo_60c26b5ca7_run_getAgent",
    ],
    functions: [
      "ws_kobo_60c26b5ca7_open",
      "ws_kobo_60c26b5ca7_get_state",
      "ws_kobo_60c26b5ca7_read_records",
    ],
    binding: "workspace",
    kinds: [
      "BuddingEvent",
      "FermentationBatch",
      "KoboAgent",
      "KoboCharterGate",
      "KoboGateReceipt",
      "SporulationRecord",
    ],
    prefix: "ws_kobo_60c26b5ca7"
  },
  {
    id: "network.itonami.koke",
    title: "Koke",
    ownerRepo: "network-awai/app-itonami-koke",
    tauri: [
      {
        repo: "network-awai/app-itonami-koke",
        path: "src-tauri/tauri.conf.json",
        revision: "b5c8fbd6247efc8e53dc8df121db47cfea13cc10"
      },
    ],
    apk: [],
    screens: ["ui://network.itonami.koke/workspace"],
    actions: [
      "ws_koke_1f67e84109_put_state",
      "ws_koke_1f67e84109_run_registerCarbon",
      "ws_koke_1f67e84109_run_releaseCarbon",
      "ws_koke_1f67e84109_run_recordOffset",
      "ws_koke_1f67e84109_run_listOffsets",
    ],
    functions: [
      "ws_koke_1f67e84109_open",
      "ws_koke_1f67e84109_get_state",
      "ws_koke_1f67e84109_read_records",
    ],
    binding: "workspace",
    kinds: [
      "CarbonBatch",
      "CarbonOffset",
      "CarbonRelease",
      "KokeCharterGate",
      "KokeGateReceipt",
      "OffsetProject",
    ],
    prefix: "ws_koke_1f67e84109"
  },
  {
    id: "network.itonami.koukoku",
    title: "Koukoku",
    ownerRepo: "network-awai/app-itonami-adserver",
    tauri: [
      {
        repo: "network-awai/app-itonami-adserver",
        path: "awai-app/src-tauri/tauri.conf.json",
        revision: "5857f930b35a66fe5bbd7682d5e39abd0b58eeb0"
      },
    ],
    apk: [],
    screens: ["ui://network.itonami.koukoku/workspace"],
    actions: ["ws_koukoku_e7412561ea_put_state"],
    functions: ["ws_koukoku_e7412561ea_open", "ws_koukoku_e7412561ea_get_state"],
    binding: "workspace",
    kinds: ["Note"],
    prefix: "ws_koukoku_e7412561ea"
  },
  {
    id: "network.itonami.koukokuscout",
    title: "Koukoku Scout",
    ownerRepo: "network-awai/app-itonami-adserver",
    tauri: [
      {
        repo: "network-awai/app-itonami-adserver",
        path: "awai-app-scout/src-tauri/tauri.conf.json",
        revision: "5857f930b35a66fe5bbd7682d5e39abd0b58eeb0"
      },
    ],
    apk: [],
    screens: ["ui://network.itonami.koukokuscout/workspace"],
    actions: ["ws_koukokuscout_16cca4aa64_put_state"],
    functions: ["ws_koukokuscout_16cca4aa64_open", "ws_koukokuscout_16cca4aa64_get_state"],
    binding: "workspace",
    kinds: ["Note"],
    prefix: "ws_koukokuscout_16cca4aa64"
  },
  {
    id: "network.itonami.kumade",
    title: "Kumade",
    ownerRepo: "cloud-itonami/app-itonami-kumade",
    tauri: [
      {
        repo: "cloud-itonami/app-itonami-kumade",
        path: "src-tauri/tauri.conf.json",
        revision: "20e15e3d19c1072a3c43f3d0e36c41eb40d807a2"
      },
      {
        repo: "network-awai/app-itonami-kumade",
        path: "src-tauri/tauri.conf.json",
        revision: "20e15e3d19c1072a3c43f3d0e36c41eb40d807a2"
      },
    ],
    apk: [],
    screens: ["ui://network.itonami.kumade/workspace"],
    actions: ["ws_kumade_09ea89331c_put_state"],
    functions: ["ws_kumade_09ea89331c_open", "ws_kumade_09ea89331c_get_state"],
    binding: "workspace",
    kinds: ["CrawlApproval", "CrawlRun", "LocalSearchIndexEntry", "WebSnapshot"],
    prefix: "ws_kumade_09ea89331c"
  },
  {
    id: "network.itonami.mangaka",
    title: "mangaka (漫画家) — AI manga publishing and reworking",
    ownerRepo: null,
    tauri: [],
    apk: [
      {
        catalog: "dev-20261217-r115",
        code: 1000,
        sha256: "25ed2f70c38ed5c51335f92d028b187b521ef3493191c79e7bf5016b1eafbbcf",
        signer: "a90ff0c5b71570eb239356bc8bf2d97005f63c6b92924e001e065b5063a2f049"
      },
    ],
    screens: ["ui://network.itonami.mangaka/workspace"],
    actions: ["ws_mangaka_bb497c0e16_put_state"],
    functions: ["ws_mangaka_bb497c0e16_open", "ws_mangaka_bb497c0e16_get_state"],
    binding: "workspace",
    kinds: ["Note"],
    prefix: "ws_mangaka_bb497c0e16"
  },
  {
    id: "network.itonami.maps",
    title: "Maps",
    ownerRepo: "network-awai/app-itonami-maps",
    tauri: [
      {
        repo: "network-awai/app-itonami-maps",
        path: "app/src-tauri/tauri.conf.json",
        revision: "21188fe82f9a7e8ddc8299539d700f04a5848cd2"
      },
    ],
    apk: [],
    screens: ["ui://network.itonami.maps/workspace"],
    actions: ["ws_maps_0217970e70_put_state"],
    functions: ["ws_maps_0217970e70_open", "ws_maps_0217970e70_get_state"],
    binding: "workspace",
    kinds: ["Note"],
    prefix: "ws_maps_0217970e70"
  },
  {
    id: "network.itonami.minori",
    title: "Minori",
    ownerRepo: "network-awai/app-itonami-minori",
    tauri: [
      {
        repo: "network-awai/app-itonami-minori",
        path: "app/src-tauri/tauri.conf.json",
        revision: "7ab5da0095e7044775685c9063b1d79a9ecc5b84"
      },
    ],
    apk: [],
    screens: ["ui://network.itonami.minori/workspace"],
    actions: ["ws_minori_8bef95a6bb_put_state"],
    functions: ["ws_minori_8bef95a6bb_open", "ws_minori_8bef95a6bb_get_state"],
    binding: "workspace",
    kinds: ["Note"],
    prefix: "ws_minori_8bef95a6bb"
  },
  {
    id: "network.itonami.moldallergy",
    title: "Mold Allergy",
    ownerRepo: "network-awai/app-itonami-mold-allergy",
    tauri: [
      {
        repo: "network-awai/app-itonami-mold-allergy",
        path: "src-tauri/tauri.conf.json",
        revision: "2a16ba03eccf957ff3d136b7a9fc1c0ab9d53f9a"
      },
    ],
    apk: [],
    screens: ["ui://network.itonami.moldallergy/workspace"],
    actions: [
      "ws_moldallergy_22be29d92f_put_state",
      "ws_moldallergy_22be29d92f_run_registerAllergen",
      "ws_moldallergy_22be29d92f_run_listAllergens",
      "ws_moldallergy_22be29d92f_run_designFormulation",
      "ws_moldallergy_22be29d92f_run_recordSafetyObservation",
      "ws_moldallergy_22be29d92f_run_getFormulation",
      "ws_moldallergy_22be29d92f_run_loadPresetAllergens",
    ],
    functions: [
      "ws_moldallergy_22be29d92f_open",
      "ws_moldallergy_22be29d92f_get_state",
      "ws_moldallergy_22be29d92f_read_records",
    ],
    binding: "workspace",
    kinds: [
      "AllergenCatalog",
      "FungalAllergen",
      "ResearchProtocol",
      "SafetyObservation",
      "SlitFormulation",
    ],
    prefix: "ws_moldallergy_22be29d92f"
  },
  {
    id: "network.itonami.mottai",
    title: "Mottai",
    ownerRepo: "cloud-itonami/app-itonami-mottai",
    tauri: [
      {
        repo: "cloud-itonami/app-itonami-mottai",
        path: "src-tauri/tauri.conf.json",
        revision: "2ef7718b25bd7b1788ea8301910c1809d5e50219"
      },
    ],
    apk: [],
    screens: ["ui://network.itonami.mottai/workspace"],
    actions: ["ws_mottai_b5c5e5e284_put_state"],
    functions: ["ws_mottai_b5c5e5e284_open", "ws_mottai_b5c5e5e284_get_state"],
    binding: "workspace",
    kinds: ["BottleneckFinding", "DeviceSnapshot", "ResourceConsumer"],
    prefix: "ws_mottai_b5c5e5e284"
  },
  {
    id: "network.itonami.nagare",
    title: "Nagare",
    ownerRepo: "network-awai/app-itonami-nagare",
    tauri: [
      {
        repo: "network-awai/app-itonami-nagare",
        path: "src-tauri/tauri.conf.json",
        revision: "ea5d8e48902b5f87879b4516cdad3cefea95aa7c"
      },
    ],
    apk: [],
    screens: ["ui://network.itonami.nagare/workspace"],
    actions: ["ws_nagare_f212454a53_put_state"],
    functions: ["ws_nagare_f212454a53_open", "ws_nagare_f212454a53_get_state"],
    binding: "workspace",
    kinds: [
      "NagareBotProposal",
      "NagareChannel",
      "NagareDistributionArtifact",
      "NagareEngagement",
      "NagarePost",
      "NagareProfile",
    ],
    prefix: "ws_nagare_f212454a53"
  },
  {
    id: "network.itonami.omikuji",
    title: "Omikuji",
    ownerRepo: "network-awai/app-itonami-omikuji",
    tauri: [
      {
        repo: "network-awai/app-itonami-omikuji",
        path: "src-tauri/tauri.conf.json",
        revision: "60247c8356e904554adc984e1dca82684fd6fa09"
      },
    ],
    apk: [],
    screens: ["ui://network.itonami.omikuji/workspace"],
    actions: [
      "ws_omikuji_6a0d03a1cf_put_state",
      "ws_omikuji_6a0d03a1cf_run_createShrine",
      "ws_omikuji_6a0d03a1cf_run_updateShrine",
      "ws_omikuji_6a0d03a1cf_run_getShrine",
      "ws_omikuji_6a0d03a1cf_run_drawFortune",
      "ws_omikuji_6a0d03a1cf_run_listFortunes",
      "ws_omikuji_6a0d03a1cf_run_getFortune",
      "ws_omikuji_6a0d03a1cf_run_resetFortune",
      "ws_omikuji_6a0d03a1cf_run_listShrines",
    ],
    functions: [
      "ws_omikuji_6a0d03a1cf_open",
      "ws_omikuji_6a0d03a1cf_get_state",
      "ws_omikuji_6a0d03a1cf_read_records",
    ],
    binding: "workspace",
    kinds: ["DrawSession", "FortuneRecord", "FortuneWeightEntry", "LocalStorageSnapshot", "Shrine"],
    prefix: "ws_omikuji_6a0d03a1cf"
  },
  {
    id: "network.itonami.ongakuka",
    title: "Ongakuka — AI Music Generator",
    ownerRepo: null,
    tauri: [],
    apk: [
      {
        catalog: "dev-20261217-r115",
        code: 1000,
        sha256: "4fb20e8c4d9493d03f8fe507d8f733198fcd09b117144883b44cfb021b2fadfb",
        signer: "a90ff0c5b71570eb239356bc8bf2d97005f63c6b92924e001e065b5063a2f049"
      },
    ],
    screens: ["ui://network.itonami.ongakuka/workspace"],
    actions: ["ws_ongakuka_821c3d9d9f_put_state"],
    functions: ["ws_ongakuka_821c3d9d9f_open", "ws_ongakuka_821c3d9d9f_get_state"],
    binding: "workspace",
    kinds: ["Note"],
    prefix: "ws_ongakuka_821c3d9d9f"
  },
  {
    id: "network.itonami.openossekai",
    title: "Open Ossekai",
    ownerRepo: "network-awai/app-itonami-open-ossekai",
    tauri: [
      {
        repo: "network-awai/app-itonami-open-ossekai",
        path: "src-tauri/tauri.conf.json",
        revision: "922ce215af75d12c76bc787c3d64b5f6cb81e4ac"
      },
    ],
    apk: [],
    screens: ["ui://network.itonami.openossekai/workspace"],
    actions: [
      "ws_openossekai_ee56526faf_put_state",
      "ws_openossekai_ee56526faf_run_registerArbitrage",
      "ws_openossekai_ee56526faf_run_getArbitrage",
      "ws_openossekai_ee56526faf_run_listArbitrage",
      "ws_openossekai_ee56526faf_run_recordJocho",
      "ws_openossekai_ee56526faf_run_listJocho",
      "ws_openossekai_ee56526faf_run_getJocho",
      "ws_openossekai_ee56526faf_run_coverage",
    ],
    functions: [
      "ws_openossekai_ee56526faf_open",
      "ws_openossekai_ee56526faf_get_state",
      "ws_openossekai_ee56526faf_read_records",
    ],
    binding: "workspace",
    kinds: [
      "ArbitrageOpportunity",
      "JochoAssessment",
      "LocalStoreRecord",
      "PassphraseDerivation",
      "ReadCapEntry",
    ],
    prefix: "ws_openossekai_ee56526faf"
  },
  {
    id: "network.itonami.organismviz",
    title: "Organism Viz",
    ownerRepo: "network-awai/app-itonami-organism-viz",
    tauri: [
      {
        repo: "network-awai/app-itonami-organism-viz",
        path: "src-tauri/tauri.conf.json",
        revision: "a816cb72302103a494f0fb293f39bd874464b03e"
      },
    ],
    apk: [],
    screens: ["ui://network.itonami.organismviz/workspace"],
    actions: [
      "ws_organismviz_25ad90ff57_put_state",
      "ws_organismviz_25ad90ff57_run_recordCycle",
      "ws_organismviz_25ad90ff57_run_computeAliveness",
      "ws_organismviz_25ad90ff57_run_checkIdealState",
      "ws_organismviz_25ad90ff57_run_assessCell",
      "ws_organismviz_25ad90ff57_run_assessApp",
      "ws_organismviz_25ad90ff57_run_listRanges",
      "ws_organismviz_25ad90ff57_run_pruningReport",
    ],
    functions: [
      "ws_organismviz_25ad90ff57_open",
      "ws_organismviz_25ad90ff57_get_state",
      "ws_organismviz_25ad90ff57_read_records",
    ],
    binding: "workspace",
    kinds: [
      "AlivenessVector",
      "CellAssessment",
      "IdealStateRange",
      "ObservationCycle",
      "OrganismApp",
      "PruningCandidate",
    ],
    prefix: "ws_organismviz_25ad90ff57"
  },
  {
    id: "network.itonami.otakiage",
    title: "Otakiage",
    ownerRepo: "network-awai/app-itonami-otakiage",
    tauri: [
      {
        repo: "network-awai/app-itonami-otakiage",
        path: "src-tauri/tauri.conf.json",
        revision: "a6b81a045c7648773e556f32e52b3df667f37bac"
      },
    ],
    apk: [],
    screens: ["ui://network.itonami.otakiage/workspace"],
    actions: [
      "ws_otakiage_09cdd048b4_put_state",
      "ws_otakiage_09cdd048b4_run_issueCertificate",
      "ws_otakiage_09cdd048b4_run_anchorCertificate",
      "ws_otakiage_09cdd048b4_run_scheduleMatsuri",
      "ws_otakiage_09cdd048b4_run_coverage",
      "ws_otakiage_09cdd048b4_run_agentChat",
      "ws_otakiage_09cdd048b4_run_submitItem",
      "ws_otakiage_09cdd048b4_run_getItem",
      "ws_otakiage_09cdd048b4_run_listItems",
      "ws_otakiage_09cdd048b4_run_requestReuse",
      "ws_otakiage_09cdd048b4_run_handover",
      "ws_otakiage_09cdd048b4_run_expire",
      "ws_otakiage_09cdd048b4_run_requestRitual",
      "ws_otakiage_09cdd048b4_run_ritualize",
    ],
    functions: [
      "ws_otakiage_09cdd048b4_open",
      "ws_otakiage_09cdd048b4_get_state",
      "ws_otakiage_09cdd048b4_read_records",
    ],
    binding: "workspace",
    kinds: [
      "AgentChatRecord",
      "Certificate",
      "MatsuriSchedule",
      "OfferingItem",
      "ReuseRequest",
      "RitualRequest",
    ],
    prefix: "ws_otakiage_09cdd048b4"
  },
  {
    id: "network.itonami.paymentdrafts",
    title: "Payment Drafts",
    ownerRepo: "network-awai/awai-os",
    tauri: [
      {
        repo: "network-awai/awai-os",
        path: "apps/payment-drafts/src-tauri/tauri.conf.json",
        revision: "961b7f7e7f1aab3cee5695997e641d339857b173"
      },
      {
        repo: "network-awai/cloud-murakumo-usb-installer",
        path: "apps/payment-drafts/src-tauri/tauri.conf.json",
        revision: "9e1c87912ee7c4fdbbd1047aafe7fff329d3c965"
      },
    ],
    apk: [
      {
        catalog: "dev-20261217-r115",
        code: 1000,
        sha256: "2637069876b59e9ac8e6cfc7138e3a6a7885d3b26e3727e007e697bf9acaaa28",
        signer: "1c73b625bebc3e897b27d74e32813c12c34628288f037eed59ec6120d6f65061"
      },
    ],
    screens: ["ui://network.itonami.paymentdrafts/workspace"],
    actions: ["ws_paymentdrafts_405fbc5311_put_state"],
    functions: ["ws_paymentdrafts_405fbc5311_open", "ws_paymentdrafts_405fbc5311_get_state"],
    binding: "workspace",
    kinds: ["Note"],
    prefix: "ws_paymentdrafts_405fbc5311"
  },
  {
    id: "network.itonami.publicfunds",
    title: "Public Funds",
    ownerRepo: "network-awai/awai-os",
    tauri: [
      {
        repo: "network-awai/awai-os",
        path: "apps/public-funds/src-tauri/tauri.conf.json",
        revision: "961b7f7e7f1aab3cee5695997e641d339857b173"
      },
      {
        repo: "network-awai/cloud-murakumo-usb-installer",
        path: "apps/public-funds/src-tauri/tauri.conf.json",
        revision: "9e1c87912ee7c4fdbbd1047aafe7fff329d3c965"
      },
    ],
    apk: [],
    screens: ["ui://network.itonami.publicfunds/workspace"],
    actions: ["ws_publicfunds_9ba6335040_put_state"],
    functions: ["ws_publicfunds_9ba6335040_open", "ws_publicfunds_9ba6335040_get_state"],
    binding: "workspace",
    kinds: ["Note"],
    prefix: "ws_publicfunds_9ba6335040"
  },
  {
    id: "network.itonami.registry",
    title: "Registry",
    ownerRepo: "cloud-itonami/app-itonami-cloud-itonami-isic-6810",
    tauri: [
      {
        repo: "cloud-itonami/app-itonami-cloud-itonami-isic-6810",
        path: "app/src-tauri/tauri.conf.json",
        revision: "c03f7285d7e87ad5175693778d3d9a2b962aae26"
      },
      {
        repo: "network-awai/app-itonami-cloud-itonami-isic-6810",
        path: "app/src-tauri/tauri.conf.json",
        revision: "c03f7285d7e87ad5175693778d3d9a2b962aae26"
      },
    ],
    apk: [],
    screens: ["ui://network.itonami.registry/workspace"],
    actions: ["ws_registry_5007ca8914_put_state"],
    functions: ["ws_registry_5007ca8914_open", "ws_registry_5007ca8914_get_state"],
    binding: "workspace",
    kinds: ["Note"],
    prefix: "ws_registry_5007ca8914"
  },
  {
    id: "network.itonami.registry.assoc",
    title: "Itonami Registry Assoc",
    ownerRepo: "cloud-itonami/app-itonami-itonami-registry",
    tauri: [
      {
        repo: "cloud-itonami/app-itonami-itonami-registry",
        path: "android/assoc/src-tauri/tauri.conf.json",
        revision: "aba2f1e26175032a42d5adb6c34eee9ef1d9b110"
      },
    ],
    apk: [
      {
        catalog: "dev-20261217-r115",
        code: 1001,
        sha256: "c731003027201adc5cd5b5c0da9972f9541cfae3785d48258069586bb69239f8",
        signer: "2dfd2669315058eab39d98e4aa2424721e2dfd752995a0597d226bd4e1e7159f"
      },
    ],
    screens: ["ui://network.itonami.registry.assoc/workspace"],
    actions: ["ws_assoc_194205e355_put_state"],
    functions: ["ws_assoc_194205e355_open", "ws_assoc_194205e355_get_state"],
    binding: "workspace",
    kinds: ["Note"],
    prefix: "ws_assoc_194205e355"
  },
  {
    id: "network.itonami.reuse",
    title: "Reuse",
    ownerRepo: "network-awai/app-itonami-reuse",
    tauri: [
      {
        repo: "network-awai/app-itonami-reuse",
        path: "src-tauri/tauri.conf.json",
        revision: "f40865b4c378358e1fadd09e07d67aa650ac503f"
      },
    ],
    apk: [],
    screens: ["ui://network.itonami.reuse/workspace"],
    actions: ["ws_reuse_afdb185c91_put_state"],
    functions: ["ws_reuse_afdb185c91_open", "ws_reuse_afdb185c91_get_state"],
    binding: "workspace",
    kinds: ["ActivityRecord", "BotProfile", "ConsentGrant", "DeviceSession", "EvidenceBundle"],
    prefix: "ws_reuse_afdb185c91"
  },
  {
    id: "network.itonami.rodo",
    title: "Rodo",
    ownerRepo: "network-awai/app-itonami-rodo",
    tauri: [
      {
        repo: "network-awai/app-itonami-rodo",
        path: "src-tauri/tauri.conf.json",
        revision: "7e07ad61ed1c8eddd58eab8176706c90115c0128"
      },
    ],
    apk: [],
    screens: ["ui://network.itonami.rodo/workspace"],
    actions: ["ws_rodo_3fee0f62c4_put_state"],
    functions: ["ws_rodo_3fee0f62c4_open", "ws_rodo_3fee0f62c4_get_state"],
    binding: "workspace",
    kinds: [
      "ApprovalEvidence",
      "BotProfile",
      "JobPosting",
      "PlacementRecord",
      "RunnerResult",
      "TalentReview",
    ],
    prefix: "ws_rodo_3fee0f62c4"
  },
  {
    id: "network.itonami.saikin",
    title: "Saikin",
    ownerRepo: "network-awai/app-itonami-saikin",
    tauri: [
      {
        repo: "network-awai/app-itonami-saikin",
        path: "src-tauri/tauri.conf.json",
        revision: "dbd00e278bc9a6e1eaf47a35e67899d830fd63ad"
      },
    ],
    apk: [],
    screens: ["ui://network.itonami.saikin/workspace"],
    actions: [
      "ws_saikin_a226d31d8b_put_state",
      "ws_saikin_a226d31d8b_run_probeEnvironment",
      "ws_saikin_a226d31d8b_run_formColony",
      "ws_saikin_a226d31d8b_run_transferSignal",
      "ws_saikin_a226d31d8b_run_handoffToKi",
      "ws_saikin_a226d31d8b_run_lyse",
    ],
    functions: [
      "ws_saikin_a226d31d8b_open",
      "ws_saikin_a226d31d8b_get_state",
      "ws_saikin_a226d31d8b_read_records",
    ],
    binding: "workspace",
    kinds: [
      "ColonyRecord",
      "KiHandoffRecord",
      "LocationRecord",
      "LyseRecord",
      "ProbeRecord",
      "TransferRecord",
    ],
    prefix: "ws_saikin_a226d31d8b"
  },
  {
    id: "network.itonami.securitiesdrafts",
    title: "Securities Drafts",
    ownerRepo: "network-awai/awai-os",
    tauri: [
      {
        repo: "network-awai/awai-os",
        path: "apps/securities-drafts/src-tauri/tauri.conf.json",
        revision: "961b7f7e7f1aab3cee5695997e641d339857b173"
      },
      {
        repo: "network-awai/cloud-murakumo-usb-installer",
        path: "apps/securities-drafts/src-tauri/tauri.conf.json",
        revision: "9e1c87912ee7c4fdbbd1047aafe7fff329d3c965"
      },
    ],
    apk: [
      {
        catalog: "dev-20261217-r115",
        code: 1000,
        sha256: "b246bf08434302c8f8a6f793d8bb97f63cea35dbd19a1fd46f829e4929446062",
        signer: "1c73b625bebc3e897b27d74e32813c12c34628288f037eed59ec6120d6f65061"
      },
    ],
    screens: ["ui://network.itonami.securitiesdrafts/workspace"],
    actions: ["ws_securitiesdrafts_3f8ead08bb_put_state"],
    functions: ["ws_securitiesdrafts_3f8ead08bb_open", "ws_securitiesdrafts_3f8ead08bb_get_state"],
    binding: "workspace",
    kinds: ["Note"],
    prefix: "ws_securitiesdrafts_3f8ead08bb"
  },
  {
    id: "network.itonami.seibutsu",
    title: "Seibutsu",
    ownerRepo: "network-awai/app-itonami-seibutsu",
    tauri: [
      {
        repo: "network-awai/app-itonami-seibutsu",
        path: "src-tauri/tauri.conf.json",
        revision: "2d6e947a2e6071665416e5ba4158ab9c34df4b1f"
      },
    ],
    apk: [],
    screens: ["ui://network.itonami.seibutsu/workspace"],
    actions: [
      "ws_seibutsu_dba900d53d_put_state",
      "ws_seibutsu_dba900d53d_run_registerTaxon",
      "ws_seibutsu_dba900d53d_run_getTaxon",
      "ws_seibutsu_dba900d53d_run_listTaxa",
      "ws_seibutsu_dba900d53d_run_deriveTraits",
      "ws_seibutsu_dba900d53d_run_listTraits",
      "ws_seibutsu_dba900d53d_run_ingestObservation",
      "ws_seibutsu_dba900d53d_run_listObservations",
      "ws_seibutsu_dba900d53d_run_coverage",
      "ws_seibutsu_dba900d53d_run_loadPresetTaxa",
    ],
    functions: [
      "ws_seibutsu_dba900d53d_open",
      "ws_seibutsu_dba900d53d_get_state",
      "ws_seibutsu_dba900d53d_read_records",
    ],
    binding: "workspace",
    kinds: ["CoverageSummary", "Observation", "PresetTaxon", "Taxon", "Trait"],
    prefix: "ws_seibutsu_dba900d53d"
  },
  {
    id: "network.itonami.shakai",
    title: "shakai",
    ownerRepo: "network-awai/network-awai-apex",
    tauri: [
      {
        repo: "network-awai/network-awai-apex",
        path: "apps/civic-workspace/android/shakai/src-tauri/tauri.conf.json",
        revision: "f99eb2689a796f6c7920c2e2ac7dbb79550139e5"
      },
    ],
    apk: [],
    screens: ["ui://network.itonami.shakai/workspace"],
    actions: ["ws_shakai_05206c8f8b_put_state"],
    functions: ["ws_shakai_05206c8f8b_open", "ws_shakai_05206c8f8b_get_state"],
    binding: "workspace",
    kinds: ["Note"],
    prefix: "ws_shakai_05206c8f8b"
  },
  {
    id: "network.itonami.shinka",
    title: "Shinka",
    ownerRepo: "network-awai/app-itonami-shinka",
    tauri: [
      {
        repo: "network-awai/app-itonami-shinka",
        path: "src-tauri/tauri.conf.json",
        revision: "275adff3a66f9fea6f19c0d3f7b1c3bc7490bc8c"
      },
    ],
    apk: [],
    screens: ["ui://network.itonami.shinka/workspace"],
    actions: [
      "ws_shinka_d41d5730b9_put_state",
      "ws_shinka_d41d5730b9_run_seedEvent",
      "ws_shinka_d41d5730b9_run_listEvents",
      "ws_shinka_d41d5730b9_run_recordJoucho",
      "ws_shinka_d41d5730b9_run_listJoucho",
      "ws_shinka_d41d5730b9_run_getJoucho",
      "ws_shinka_d41d5730b9_run_coverage",
    ],
    functions: [
      "ws_shinka_d41d5730b9_open",
      "ws_shinka_d41d5730b9_get_state",
      "ws_shinka_d41d5730b9_read_records",
    ],
    binding: "workspace",
    kinds: [
      "ActorProfile",
      "CoverageMetric",
      "EncryptionKeyBundle",
      "HistoricalEvent",
      "JouchoAssessment",
    ],
    prefix: "ws_shinka_d41d5730b9"
  },
  {
    id: "network.itonami.shirohan",
    title: "Shirohan 白版",
    ownerRepo: null,
    tauri: [],
    apk: [
      {
        catalog: "dev-20261217-r115",
        code: 1,
        sha256: "cbe5122d22b050360a2f22e7a3e3573f35311e33b3d0b8b0583c1e8a2767494c",
        signer: "2507930b6c21b3c1cd0655527227dba75772096eff85e887bfcce2fb25b49b29"
      },
    ],
    screens: ["ui://network.itonami.shirohan/workspace"],
    actions: ["ws_shirohan_8b6dec8581_put_state"],
    functions: ["ws_shirohan_8b6dec8581_open", "ws_shirohan_8b6dec8581_get_state"],
    binding: "workspace",
    kinds: ["Note"],
    prefix: "ws_shirohan_8b6dec8581"
  },
  {
    id: "network.itonami.soudan",
    title: "Soudan",
    ownerRepo: "network-awai/awai-os",
    tauri: [
      {
        repo: "network-awai/awai-os",
        path: "apps/soudan/src-tauri/tauri.conf.json",
        revision: "961b7f7e7f1aab3cee5695997e641d339857b173"
      },
      {
        repo: "network-awai/cloud-murakumo-usb-installer",
        path: "apps/soudan/src-tauri/tauri.conf.json",
        revision: "9e1c87912ee7c4fdbbd1047aafe7fff329d3c965"
      },
    ],
    apk: [],
    screens: ["ui://network.itonami.soudan/workspace"],
    actions: ["ws_soudan_2dd62092d2_put_state"],
    functions: ["ws_soudan_2dd62092d2_open", "ws_soudan_2dd62092d2_get_state"],
    binding: "workspace",
    kinds: ["Note"],
    prefix: "ws_soudan_2dd62092d2"
  },
  {
    id: "network.itonami.syachi",
    title: "Syachi",
    ownerRepo: "cloud-itonami/app-itonami-syachi",
    tauri: [
      {
        repo: "cloud-itonami/app-itonami-syachi",
        path: "src-tauri/tauri.conf.json",
        revision: "99f508eadfcbce2957547e0aefac1cd1855d0348"
      },
    ],
    apk: [],
    screens: ["ui://network.itonami.syachi/workspace"],
    actions: ["ws_syachi_da144c0bac_put_state"],
    functions: ["ws_syachi_da144c0bac_open", "ws_syachi_da144c0bac_get_state"],
    binding: "workspace",
    kinds: [
      "DeliveryStageRun",
      "DeployExecutionReceipt",
      "DeployPipelineTarget",
      "OrgOsdkAdoptionRecord",
      "PrGovernancePolicyRun",
      "SyachiActionConfirmationPolicy",
      "SyachiAgentPlugin",
      "SyachiAgentUsage",
      "SyachiAuditRecord",
      "SyachiAutomation",
      "SyachiBot",
      "SyachiBotOrgChart",
      "SyachiHost",
      "SyachiMcpAppResource",
      "SyachiMcpServer",
      "SyachiMessage",
      "SyachiMigrationGap",
      "SyachiOrcaFeature",
      "SyachiPluginCapabilityGrant",
      "SyachiPluginInvocation",
      "SyachiProject",
      "SyachiRemoteDevice",
      "SyachiRemoteInputPolicy",
      "SyachiRemoteInputReceipt",
      "SyachiRemoteScreenFrame",
      "SyachiRemoteScreenSession",
      "SyachiSession",
      "SyachiSshHost",
      "SyachiSshHostKeyPin",
      "SyachiStageEstimate",
      "SyachiStageSpan",
      "SyachiWorkItem",
      "SyachiWorktree",
      "WorktreeControlRecord",
    ],
    prefix: "ws_syachi_da144c0bac"
  },
  {
    id: "network.itonami.tanaoroshi",
    title: "Tanaoroshi",
    ownerRepo: null,
    tauri: [],
    apk: [],
    screens: ["ui://network.itonami.tanaoroshi/app"],
    actions: ["tanaoroshi_record"],
    functions: [
      "tanaoroshi_volumes",
      "tanaoroshi_supervise",
      "tanaoroshi_activity",
      "tanaoroshi_zones",
      "tanaoroshi_placement",
      "tanaoroshi_placement-report",
      "tanaoroshi_create-worktree",
      "tanaoroshi_finish-check",
      "tanaoroshi_shipPlan",
      "tanaoroshi_shipState",
      "tanaoroshi_cleanupPlan",
      "tanaoroshi_classify-consumer",
      "tanaoroshi_decide-consumer",
      "tanaoroshi_list",
      "tanaoroshi_why",
      "tanaoroshi_find",
      "tanaoroshi_gaps",
      "tanaoroshi_history",
    ],
    binding: "in-process",
    kinds: ["Note"]
  },
  {
    id: "network.itonami.tawami",
    title: "Tawami",
    ownerRepo: "network-awai/app-itonami-tawami",
    tauri: [
      {
        repo: "network-awai/app-itonami-tawami",
        path: "app/src-tauri/tauri.conf.json",
        revision: "cba66b55da990b9a22918d77e23391792028175e"
      },
    ],
    apk: [],
    screens: ["ui://network.itonami.tawami/workspace"],
    actions: ["ws_tawami_5f241cd02b_put_state"],
    functions: ["ws_tawami_5f241cd02b_open", "ws_tawami_5f241cd02b_get_state"],
    binding: "workspace",
    kinds: ["Note"],
    prefix: "ws_tawami_5f241cd02b"
  },
  {
    id: "network.itonami.tomoshibi",
    title: "Tomoshibi",
    ownerRepo: "network-awai/app-itonami-tomoshibi",
    tauri: [
      {
        repo: "network-awai/app-itonami-tomoshibi",
        path: "app/src-tauri/tauri.conf.json",
        revision: "ba676c18213c4e70e71290bdc673620fdb585dc5"
      },
    ],
    apk: [],
    screens: ["ui://network.itonami.tomoshibi/workspace"],
    actions: ["ws_tomoshibi_b95a23793a_put_state"],
    functions: ["ws_tomoshibi_b95a23793a_open", "ws_tomoshibi_b95a23793a_get_state"],
    binding: "workspace",
    kinds: ["Note"],
    prefix: "ws_tomoshibi_b95a23793a"
  },
  {
    id: "network.itonami.torifune",
    title: "Torifune",
    ownerRepo: "network-awai/app-itonami-torifune",
    tauri: [
      {
        repo: "network-awai/app-itonami-torifune",
        path: "app/src-tauri/tauri.conf.json",
        revision: "a5371bbba35270a83df4ffc8c8dce10098635b17"
      },
    ],
    apk: [],
    screens: ["ui://network.itonami.torifune/workspace"],
    actions: ["ws_torifune_4d2eb70e8b_put_state"],
    functions: ["ws_torifune_4d2eb70e8b_open", "ws_torifune_4d2eb70e8b_get_state"],
    binding: "workspace",
    kinds: ["Note"],
    prefix: "ws_torifune_4d2eb70e8b"
  },
  {
    id: "network.itonami.torihiki",
    title: "Torihiki",
    ownerRepo: null,
    tauri: [],
    apk: [
      {
        catalog: "dev-20261217-r115",
        code: 1,
        sha256: "0717795a3c05934d70a7791edaa2848d8264210ba1af6e2b2d01f0429a7cf86f",
        signer: "2507930b6c21b3c1cd0655527227dba75772096eff85e887bfcce2fb25b49b29"
      },
    ],
    screens: ["ui://network.itonami.torihiki/workspace"],
    actions: ["ws_torihiki_0c7aca7d04_put_state"],
    functions: ["ws_torihiki_0c7aca7d04_open", "ws_torihiki_0c7aca7d04_get_state"],
    binding: "workspace",
    kinds: ["Note"],
    prefix: "ws_torihiki_0c7aca7d04"
  },
  {
    id: "network.itonami.torihiki.bot",
    title: "Torihiki",
    ownerRepo: "cloud-itonami/app-itonami-torihiki",
    tauri: [
      {
        repo: "cloud-itonami/app-itonami-torihiki",
        path: "app/src-tauri/tauri.conf.json",
        revision: "9f329685d428db02209bf67885b9cf359603567b"
      },
      {
        repo: "network-awai/app-itonami-torihiki",
        path: "app/src-tauri/tauri.conf.json",
        revision: "3af8535e30fc147ce92a08c0cd41d25dfc633ff2"
      },
    ],
    apk: [
      {
        catalog: "dev-20261217-r115",
        code: 1000,
        sha256: "797013c7abbd395eb09a75551838018a90211864b7012d0d7ccba1326556f99c",
        signer: "2507930b6c21b3c1cd0655527227dba75772096eff85e887bfcce2fb25b49b29"
      },
    ],
    screens: ["ui://network.itonami.torihiki.bot/workspace"],
    actions: ["ws_bot_c1224caafa_put_state"],
    functions: ["ws_bot_c1224caafa_open", "ws_bot_c1224caafa_get_state"],
    binding: "workspace",
    kinds: ["Note"],
    prefix: "ws_bot_c1224caafa"
  },
  {
    id: "network.itonami.training",
    title: "murakumo traning",
    ownerRepo: "network-awai/app-itonami-training",
    tauri: [
      {
        repo: "network-awai/app-itonami-training",
        path: "src-tauri/tauri.conf.json",
        revision: "303d61f1ee4fca0fdca6ecd46664cf1e0805e429"
      },
    ],
    apk: [],
    screens: ["ui://network.itonami.training/workspace"],
    actions: ["ws_training_7a42cf6b07_put_state"],
    functions: ["ws_training_7a42cf6b07_open", "ws_training_7a42cf6b07_get_state"],
    binding: "workspace",
    kinds: ["Note"],
    prefix: "ws_training_7a42cf6b07"
  },
  {
    id: "network.itonami.tsukuru",
    title: "Tsukuru",
    ownerRepo: "cloud-itonami/app-itonami-tsukuru",
    tauri: [
      {
        repo: "cloud-itonami/app-itonami-tsukuru",
        path: "src-tauri/tauri.conf.json",
        revision: "dcc3f4e77c747014b49489f3e2907944c692dceb"
      },
      {
        repo: "network-awai/app-itonami-tsukuru",
        path: "src-tauri/tauri.conf.json",
        revision: "dcc3f4e77c747014b49489f3e2907944c692dceb"
      },
    ],
    apk: [],
    screens: ["ui://network.itonami.tsukuru/workspace"],
    actions: ["ws_tsukuru_b82b4a06e1_put_state"],
    functions: ["ws_tsukuru_b82b4a06e1_open", "ws_tsukuru_b82b4a06e1_get_state"],
    binding: "workspace",
    kinds: [
      "TsukuruAuditRecord",
      "TsukuruBotDraft",
      "TsukuruCatalogListing",
      "TsukuruDesignArtifact",
      "TsukuruFactoryFacility",
      "TsukuruPurchaseOrder",
      "TsukuruQualityInspection",
      "TsukuruRfqInquiry",
      "TsukuruSampleRequest",
      "TsukuruShipment",
      "TsukuruSupplier",
      "TsukuruSupplierQuote",
      "TsukuruTradeAssurance",
    ],
    prefix: "ws_tsukuru_b82b4a06e1"
  },
  {
    id: "network.itonami.tsumugi",
    title: "Tsumugi",
    ownerRepo: "network-awai/app-itonami-tsumugi",
    tauri: [
      {
        repo: "network-awai/app-itonami-tsumugi",
        path: "app/src-tauri/tauri.conf.json",
        revision: "4b51d978107913756bf53397e88b95cbd4a67951"
      },
    ],
    apk: [],
    screens: ["ui://network.itonami.tsumugi/workspace"],
    actions: ["ws_tsumugi_61698b26ab_put_state"],
    functions: ["ws_tsumugi_61698b26ab_open", "ws_tsumugi_61698b26ab_get_state"],
    binding: "workspace",
    kinds: ["Note"],
    prefix: "ws_tsumugi_61698b26ab"
  },
  {
    id: "network.itonami.umisachi",
    title: "Umisachi",
    ownerRepo: "network-awai/app-itonami-umisachi",
    tauri: [
      {
        repo: "network-awai/app-itonami-umisachi",
        path: "app/src-tauri/tauri.conf.json",
        revision: "25cffee0ed9441aacf80edf18c6b8e29f998f066"
      },
    ],
    apk: [],
    screens: ["ui://network.itonami.umisachi/workspace"],
    actions: ["ws_umisachi_355c20693a_put_state"],
    functions: ["ws_umisachi_355c20693a_open", "ws_umisachi_355c20693a_get_state"],
    binding: "workspace",
    kinds: ["Note"],
    prefix: "ws_umisachi_355c20693a"
  },
  {
    id: "network.itonami.wakai",
    title: "Wakai",
    ownerRepo: "network-awai/app-itonami-wakai",
    tauri: [
      {
        repo: "network-awai/app-itonami-wakai",
        path: "app/src-tauri/tauri.conf.json",
        revision: "34bb9b56c9cedb78630de09e1e1f7d0873da6221"
      },
    ],
    apk: [],
    screens: ["ui://network.itonami.wakai/workspace"],
    actions: ["ws_wakai_70ca07d688_put_state"],
    functions: ["ws_wakai_70ca07d688_open", "ws_wakai_70ca07d688_get_state"],
    binding: "workspace",
    kinds: ["Note"],
    prefix: "ws_wakai_70ca07d688"
  },
  {
    id: "network.itonami.x402",
    title: "x402 Pay",
    ownerRepo: "network-awai/awai-os",
    tauri: [
      {
        repo: "network-awai/awai-os",
        path: "apps/x402/src-tauri/tauri.conf.json",
        revision: "961b7f7e7f1aab3cee5695997e641d339857b173"
      },
      {
        repo: "network-awai/cloud-murakumo-usb-installer",
        path: "apps/x402/src-tauri/tauri.conf.json",
        revision: "9e1c87912ee7c4fdbbd1047aafe7fff329d3c965"
      },
    ],
    apk: [],
    screens: ["ui://network.itonami.x402/workspace"],
    actions: ["ws_x402_0e99eff43b_put_state"],
    functions: ["ws_x402_0e99eff43b_open", "ws_x402_0e99eff43b_get_state"],
    binding: "workspace",
    kinds: ["Note"],
    prefix: "ws_x402_0e99eff43b"
  },
  {
    id: "network.itonami.yotei",
    title: "Yotei",
    ownerRepo: "network-awai/app-yotei",
    tauri: [
      {
        repo: "network-awai/app-yotei",
        path: "src-tauri/tauri.conf.json",
        revision: "7939149a1ad6315c6f52e10600087c0737e6e2f8"
      },
      {
        repo: "network-awai/awai-os",
        path: "apps/yotei/src-tauri/tauri.conf.json",
        revision: "961b7f7e7f1aab3cee5695997e641d339857b173"
      },
      {
        repo: "network-awai/cloud-murakumo-usb-installer",
        path: "apps/yotei/src-tauri/tauri.conf.json",
        revision: "9e1c87912ee7c4fdbbd1047aafe7fff329d3c965"
      },
    ],
    apk: [
      {
        catalog: "dev-20261217-r115",
        code: 3000,
        sha256: "bdd8d01dba52af852372b8cb3424419efd772cf9e00fd700887e3fe464df71cd",
        signer: "2507930b6c21b3c1cd0655527227dba75772096eff85e887bfcce2fb25b49b29"
      },
    ],
    screens: ["ui://network.itonami.yotei/workspace"],
    actions: ["ws_yotei_fdf5cea753_put_state"],
    functions: ["ws_yotei_fdf5cea753_open", "ws_yotei_fdf5cea753_get_state"],
    binding: "workspace",
    kinds: [
      "Calendar",
      "CalendarAttendee",
      "CalendarEvent",
      "CalendarResource",
      "CalendarShare",
      "OverlapCheck",
      "RecurrenceRule",
      "ReminderRule",
      "ScheduleProposal",
    ],
    prefix: "ws_yotei_fdf5cea753"
  },
  {
    id: "network.itonami.yudane",
    title: "Yudane",
    ownerRepo: "network-awai/app-itonami-yudane",
    tauri: [
      {
        repo: "network-awai/app-itonami-yudane",
        path: "app/src-tauri/tauri.conf.json",
        revision: "4892085bec0862cba3335d415358d6d32ce3e2c2"
      },
    ],
    apk: [],
    screens: ["ui://network.itonami.yudane/workspace"],
    actions: ["ws_yudane_0d8cebab91_put_state"],
    functions: ["ws_yudane_0d8cebab91_open", "ws_yudane_0d8cebab91_get_state"],
    binding: "workspace",
    kinds: ["Note"],
    prefix: "ws_yudane_0d8cebab91"
  },
  {
    id: "plugin:bengo-bengoshi",
    title: "Bengo-Bengoshi (ISCO-2611)",
    ownerRepo: null,
    tauri: [],
    apk: [],
    screens: ["ui://itonami/bengo-bengoshi/app"],
    actions: [],
    functions: [],
    binding: "plugin",
    kinds: ["Note"]
  },
  {
    id: "plugin:bengo-soudan",
    title: "Bengo-Soudan (Tojisha Workspace)",
    ownerRepo: null,
    tauri: [],
    apk: [],
    screens: ["ui://itonami/bengo-soudan/app"],
    actions: [],
    functions: [],
    binding: "plugin",
    kinds: ["Note"]
  },
  {
    id: "plugin:genjitsu",
    title: "Genjitsu (現実)",
    ownerRepo: null,
    tauri: [],
    apk: [],
    screens: ["ui://syachi/genjitsu/tree"],
    actions: [],
    functions: [],
    binding: "plugin",
    kinds: ["Note"]
  },
  {
    id: "plugin:gijiroku",
    title: "Gijiroku (会議参加・議事録)",
    ownerRepo: null,
    tauri: [],
    apk: [],
    screens: ["ui://itonami/gijiroku/app"],
    actions: [],
    functions: [],
    binding: "plugin",
    kinds: ["Note"]
  },
  {
    id: "plugin:gyosei-tetsuzuki",
    title: "Gyosei-Tetsuzuki (Horei CID & Dokusen Gyomu Mon)",
    ownerRepo: null,
    tauri: [],
    apk: [],
    screens: ["ui://itonami/gyosei-tetsuzuki/app"],
    actions: [],
    functions: [],
    binding: "plugin",
    kinds: ["Note"]
  },
  {
    id: "plugin:handan",
    title: "Handan (判断)",
    ownerRepo: null,
    tauri: [],
    apk: [],
    screens: ["ui://syachi/handan/tree"],
    actions: [],
    functions: [],
    binding: "plugin",
    kinds: ["Note"]
  },
  {
    id: "plugin:handan-worker",
    title: "Handan · Software Engineer",
    ownerRepo: null,
    tauri: [],
    apk: [],
    screens: ["ui://syachi-app/handan-worker"],
    actions: [],
    functions: [],
    binding: "plugin",
    kinds: ["Note"]
  },
  {
    id: "plugin:horitsu-jimusho",
    title: "Horitsu-Jimusho (Soshiki Tosei)",
    ownerRepo: null,
    tauri: [],
    apk: [],
    screens: ["ui://itonami/horitsu-jimusho/app"],
    actions: [],
    functions: [],
    binding: "plugin",
    kinds: ["Note"]
  },
  {
    id: "plugin:kensatsu",
    title: "Kensatsu (Koryu Kikan & Shoko Kaiji)",
    ownerRepo: null,
    tauri: [],
    apk: [],
    screens: ["ui://itonami/kensatsu/app"],
    actions: [],
    functions: [],
    binding: "plugin",
    kinds: ["Note"]
  },
  {
    id: "plugin:okaimono",
    title: "Okaimono (3-Ring Commons & D2C OEM Marketplace)",
    ownerRepo: null,
    tauri: [],
    apk: [],
    screens: ["ui://itonami/okaimono/app"],
    actions: [],
    functions: [],
    binding: "plugin",
    kinds: ["Note"]
  },
  {
    id: "plugin:omise",
    title: "Omise (Shopify-Benchmarked Storefront)",
    ownerRepo: null,
    tauri: [],
    apk: [],
    screens: ["ui://itonami/omise/app"],
    actions: [],
    functions: [],
    binding: "plugin",
    kinds: ["Note"]
  },
  {
    id: "plugin:saiban",
    title: "Saiban (Saibansho / Saibankan ISCO-2612)",
    ownerRepo: null,
    tauri: [],
    apk: [],
    screens: ["ui://itonami/saiban/app"],
    actions: [],
    functions: [],
    binding: "plugin",
    kinds: ["Note"]
  },
  {
    id: "plugin:shikakari",
    title: "Shikakari (仕掛かり — WIP Organizer)",
    ownerRepo: null,
    tauri: [],
    apk: [],
    screens: ["ui://syachi/shikakari/board"],
    actions: [],
    functions: [],
    binding: "plugin",
    kinds: ["Note"]
  },
  {
    id: "plugin:shuppisha",
    title: "Shuppisha (Seller Central & Payout Portal)",
    ownerRepo: null,
    tauri: [],
    apk: [],
    screens: ["ui://itonami/shuppisha/app"],
    actions: [],
    functions: [],
    binding: "plugin",
    kinds: ["Note"]
  },
  {
    id: "plugin:souko",
    title: "Souko (FBA-Benchmarked WMS & Fulfillment)",
    ownerRepo: null,
    tauri: [],
    apk: [],
    screens: ["ui://itonami/souko/app"],
    actions: [],
    functions: [],
    binding: "plugin",
    kinds: ["Note"]
  },
  {
    id: "plugin:tayori",
    title: "Tayori (便り・エージェントメール受信)",
    ownerRepo: null,
    tauri: [],
    apk: [],
    screens: ["ui://itonami/tayori/app"],
    actions: [],
    functions: [],
    binding: "plugin",
    kinds: ["Note"]
  },
  {
    id: "plugin:touki",
    title: "Touki (登記・商業登記電子証明書)",
    ownerRepo: null,
    tauri: [],
    apk: [],
    screens: ["ui://itonami/touki/app"],
    actions: [],
    functions: [],
    binding: "plugin",
    kinds: ["Note"]
  },
];

export const unresolved: readonly string[] = [];
export const historicalOnly: readonly { repo: string; path: string; identifier: string | null }[] = [];

export const catalog = { schema: "itonami.applications.v1", applications, unresolved, historicalOnly } as const;

export function validateApplications(rows: readonly Application[]): void {
  const ids = new Set<string>();
  const operations = new Set<string>();
  const bindings = new Set(["workspace", "host", "in-process", "plugin", "unknown"]);
  for (const row of rows) {
    if (!row.id.trim() || ids.has(row.id)) throw new Error("APPLICATION_ID");
    ids.add(row.id);
    if (!row.title.trim()) throw new Error("APPLICATION_TITLE:" + row.id);
    if (!bindings.has(row.binding)) throw new Error("APPLICATION_BINDING:" + row.id);
    if (row.prefix !== undefined && !row.prefix.trim()) throw new Error("APPLICATION_PREFIX:" + row.id);
    for (const value of [...row.screens, ...row.actions, ...row.functions, ...(row.kinds ?? [])]) {
      if (!value.trim()) throw new Error("APPLICATION_VALUE:" + row.id);
    }
    for (const op of [...row.actions, ...row.functions]) {
      if (operations.has(op)) throw new Error("OPERATION_ID");
      operations.add(op);
    }
    for (const apk of row.apk) {
      if (!/^[a-f0-9]{64}$/.test(apk.sha256) || !Number.isSafeInteger(apk.code)) throw new Error("APK_ID");
    }
  }
}

validateApplications(applications);
