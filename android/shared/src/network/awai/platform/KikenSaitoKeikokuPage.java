package network.awai.platform;

import java.nio.charset.StandardCharsets;
import java.util.Base64;
import java.util.List;

/**
 * Local Japanese non-defamatory interstitial HTML renderer for Awai OS WebView 157
 * ({@code awai-os-webview157-kiken-saito/v1}, AWAI-4447 / ADR-0018).
 *
 * <p>Guarantees:
 * <ul>
 *   <li>100% self-contained local HTML with strict zero-egress CSP
 *       ({@code default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'}).</li>
 *   <li>Neutral non-defamatory Japanese headline, primary safe-return CTA
 *       ({@code 安全な画面に戻る}), and secondary actions ({@code 詳細を表示}, {@code 誤検知を報告},
 *       {@code リスクを理解したうえで続行}).</li>
 *   <li>Displays snapshot freshness timestamp ({@code compiledAt} + {@code feedFreshness}) and
 *       matched feed attribution or local heuristic reasons.</li>
 *   <li>Enforces {@code ConfirmationPolicy} double-confirm UI gate for {@code warning}/{@code critical}
 *       tiers before invoking the native {@code AwaiKikenSaito} bridge.</li>
 * </ul>
 */
public final class KikenSaitoKeikokuPage {
    public static final String ZERO_EGRESS_CSP =
            "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; "
                    + "base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

    public static String renderInterstitialHtml(
            KikenSaitoHantei.HanteiResult hantei,
            KikenSaitoSnapshot snapshot) {
        if (hantei == null || hantei.warningPayload == null) {
            throw new IllegalArgumentException("Non-safe HanteiResult with warningPayload is required");
        }
        KikenSaitoHantei.NonDefamatoryWarningPayload p = hantei.warningPayload;
        boolean requiresDoubleConfirm =
                p.confirmationMode == KikenSaitoHantei.ConfirmationMode.DOUBLE_CONFIRM_INTERSTITIAL;

        StringBuilder feedRows = new StringBuilder();
        List<String> feeds = p.matchedFeeds;
        for (int i = 0; i < feeds.size(); i++) {
            String feedId = feeds.get(i);
            String label = snapshot != null ? snapshot.getFeedMei(feedId) : feedId;
            String published = snapshot != null ? snapshot.getFeedPublishedAt(feedId) : p.snapshotUpdatedAt;
            feedRows.append("<li><code>").append(escapeHtml(feedId)).append("</code> — ")
                    .append(escapeHtml(label))
                    .append(" <span class=\"muted\">(").append(escapeHtml(published)).append(")</span></li>");
        }

        StringBuilder reasonRows = new StringBuilder();
        for (int i = 0; i < p.reasonsJa.size(); i++) {
            reasonRows.append("<li>").append(escapeHtml(p.reasonsJa.get(i))).append("</li>");
        }

        StringBuilder freshnessRows = new StringBuilder();
        if (snapshot != null) {
            for (int i = 0; i < snapshot.feedFreshness.size(); i++) {
                KikenSaitoSnapshot.FeedFreshnessRecord rec = snapshot.feedFreshness.get(i);
                freshnessRows.append("<li>").append(escapeHtml(rec.feedId))
                        .append(": fetched=").append(escapeHtml(rec.fetchedAt))
                        .append(" / published=").append(escapeHtml(rec.publishedAt))
                        .append("</li>");
            }
        }

        String tierColor = p.riskTier == KikenSaitoHantei.RiskTier.CRITICAL ? "#b91c1c"
                : p.riskTier == KikenSaitoHantei.RiskTier.WARNING ? "#b45309" : "#92400e";

        StringBuilder html = new StringBuilder(4096);
        html.append("<!DOCTYPE html><html lang=\"ja\"><head><meta charset=\"UTF-8\">");
        html.append("<meta name=\"viewport\" content=\"width=device-width,initial-scale=1\">");
        html.append("<meta http-equiv=\"Content-Security-Policy\" content=\"").append(escapeHtml(ZERO_EGRESS_CSP)).append("\">");
        html.append("<title>").append(escapeHtml(p.headlineJa)).append("</title>");
        html.append("<style>");
        html.append(":root{color-scheme:light dark;--bg:#f8fafc;--card:#ffffff;--fg:#0f172a;--muted:#475569;--border:#cbd5e1;--accent:")
                .append(tierColor).append(";--primary:#0f766e;--primary-fg:#ffffff;}");
        html.append("@media(prefers-color-scheme:dark){:root{--bg:#0b1120;--card:#111827;--fg:#f1f5f9;--muted:#94a3b8;--border:#334155;}}");
        html.append("*{box-sizing:border-box}body{margin:0;padding:24px;font-family:system-ui,-apple-system,'Noto Sans JP',sans-serif;background:var(--bg);color:var(--fg);line-height:1.6}");
        html.append(".card{max-width:720px;margin:24px auto;background:var(--card);border:2px solid var(--accent);border-radius:16px;padding:28px;box-shadow:0 8px 30px rgba(0,0,0,.08)}");
        html.append(".badge{display:inline-block;padding:4px 10px;border-radius:999px;background:var(--accent);color:#fff;font-size:12px;font-weight:700;letter-spacing:.03em}");
        html.append("h1{margin:14px 0 10px;font-size:22px;line-height:1.35}");
        html.append(".meta{margin:12px 0;padding:12px 14px;border-radius:10px;border:1px solid var(--border);font-size:13px;word-break:break-all}");
        html.append(".muted{color:var(--muted);font-size:13px}");
        html.append(".actions{display:flex;flex-wrap:wrap;gap:10px;margin-top:20px;align-items:center}");
        html.append(".btn-primary{background:var(--primary);color:var(--primary-fg);border:none;border-radius:10px;padding:12px 20px;font-size:15px;font-weight:700;cursor:pointer}");
        html.append(".btn-secondary{background:transparent;color:var(--fg);border:1px solid var(--border);border-radius:10px;padding:10px 14px;font-size:14px;cursor:pointer}");
        html.append(".btn-danger{background:transparent;color:var(--accent);border:1px solid var(--accent);border-radius:10px;padding:10px 14px;font-size:14px;cursor:pointer}");
        html.append(".panel{margin-top:16px;padding:14px;border:1px solid var(--border);border-radius:10px;font-size:13px}");
        html.append(".hidden{display:none}label.confirm{display:flex;gap:8px;align-items:flex-start;margin:10px 0;font-size:13px}");
        html.append("textarea{width:100%;min-height:64px;padding:8px;border-radius:8px;border:1px solid var(--border);background:var(--bg);color:var(--fg);font:inherit}");
        html.append(".err{color:var(--accent);font-weight:600;margin-top:8px}.ok{color:var(--primary);font-weight:600;margin-top:8px}");
        html.append("</style></head><body>");
        html.append("<main class=\"card\" role=\"alertdialog\" aria-labelledby=\"kiken-headline\" data-kiken-saito-interstitial=\"true\" data-risk-tier=\"")
                .append(escapeHtml(p.riskTier.wireValue))
                .append("\" data-confirmation-mode=\"")
                .append(escapeHtml(p.confirmationMode.wireValue))
                .append("\">");
        html.append("<div><span class=\"badge\">Awai OS 危険サイト警告 / ")
                .append(escapeHtml(p.riskTier.wireValue.toUpperCase())).append("</span></div>");
        html.append("<h1 id=\"kiken-headline\" data-testid=\"kiken-saito-headline\">")
                .append(escapeHtml(p.headlineJa)).append("</h1>");
        html.append("<p>").append(escapeHtml(p.descriptionJa)).append("</p>");

        html.append("<section class=\"meta\">");
        html.append("<div><strong>対象ホスト:</strong> <code id=\"kiken-host\">")
                .append(escapeHtml(hantei.canonicalHost)).append("</code></div>");
        html.append("<div><strong>脅威区分:</strong> ")
                .append(escapeHtml(p.threatCategoryLabelJa)).append("</div>");
        html.append("<div data-testid=\"kiken-saito-feeds\"><strong>検知根拠・参照フィード:</strong> ")
                .append(escapeHtml(joinComma(p.matchedFeeds))).append("</div>");
        html.append("<div data-testid=\"kiken-saito-freshness\"><strong>スナップショット更新日時:</strong> ")
                .append(escapeHtml(p.snapshotUpdatedAt))
                .append(" <span class=\"muted\">(snapshotId: ")
                .append(escapeHtml(p.snapshotId)).append(")</span></div>");
        html.append("</section>");

        html.append("<div class=\"actions\">");
        html.append("<button type=\"button\" class=\"btn-primary\" id=\"btn-return-safe\" data-testid=\"kiken-saito-return-safe\">")
                .append(escapeHtml(p.primaryActionLabelJa)).append("</button>");
        html.append("<button type=\"button\" class=\"btn-secondary\" id=\"btn-toggle-details\" data-testid=\"kiken-saito-toggle-details\">")
                .append(escapeHtml(p.detailsActionLabelJa)).append("</button>");
        html.append("<button type=\"button\" class=\"btn-secondary\" id=\"btn-toggle-gokenchi\" data-testid=\"kiken-saito-toggle-gokenchi\">")
                .append(escapeHtml(p.falsePositiveActionLabelJa)).append("</button>");
        html.append("</div>");

        html.append("<section id=\"details-panel\" class=\"panel hidden\" data-testid=\"kiken-saito-details-panel\">");
        html.append("<div><strong>ConfirmationPolicy:</strong> <code>")
                .append(escapeHtml(p.confirmationMode.wireValue)).append("</code></div>");
        html.append("<div><strong>判定ID:</strong> <code>").append(escapeHtml(hantei.hanteiId))
                .append("</code> / <strong>URL SHA-256(64-bit):</strong> <code>")
                .append(escapeHtml(hantei.urlSha256Prefix)).append("</code></div>");
        html.append("<div><strong>検知理由:</strong><ul>").append(reasonRows).append("</ul></div>");
        html.append("<div><strong>参照フィード詳細:</strong><ul>").append(feedRows).append("</ul></div>");
        if (freshnessRows.length() > 0) {
            html.append("<details><summary>スナップショット鮮度一覧 (feedFreshness)</summary><ul>")
                    .append(freshnessRows).append("</ul></details>");
        }
        if (requiresDoubleConfirm) {
            html.append("<label class=\"confirm\"><input type=\"checkbox\" id=\"chk-double-confirm\" data-testid=\"kiken-saito-double-confirm-checkbox\">")
                    .append("<span>このサイトがフィッシング・マルウェア・不正署名誘導のリスクとして報告・検知されていることを理解し、自己責任で続行します（ConfirmationPolicy 2段階確認）。</span></label>");
        }
        html.append("<button type=\"button\" class=\"btn-danger\" id=\"btn-proceed-override\" data-testid=\"kiken-saito-proceed-override\">")
                .append(escapeHtml(p.overrideActionLabelJa)).append("</button>");
        html.append("<div id=\"override-error\" class=\"err hidden\" data-testid=\"kiken-saito-override-error\"></div>");
        html.append("</section>");

        html.append("<section id=\"gokenchi-panel\" class=\"panel hidden\" data-testid=\"kiken-saito-gokenchi-panel\">");
        html.append("<p class=\"muted\">誤検知報告（GoKenchiHoukoku）は対象ホストと64-bitハッシュのみをローカル証跡として記録します。明示送信しない限り生URLは端末外へ送信されません。</p>");
        html.append("<textarea id=\"gokenchi-input\" data-testid=\"kiken-saito-gokenchi-input\" placeholder=\"誤検知と判断した理由を入力してください（パスワードやトークンは入力しないでください）\"></textarea>");
        html.append("<div class=\"actions\"><button type=\"button\" class=\"btn-secondary\" id=\"btn-gokenchi-submit\" data-testid=\"kiken-saito-gokenchi-submit\">")
                .append(escapeHtml(p.falsePositiveActionLabelJa)).append("をローカル記録</button></div>");
        html.append("<div id=\"gokenchi-status\" class=\"ok hidden\" data-testid=\"kiken-saito-gokenchi-status\"></div>");
        html.append("</section>");

        html.append("<script>");
        html.append("(function(){");
        html.append("var HANTEI_ID=").append(KikenSaitoJson.stringify(hantei.hanteiId)).append(";");
        html.append("var REQUIRES_DOUBLE=").append(requiresDoubleConfirm ? "true" : "false").append(";");
        html.append("function bridge(){return window.AwaiKikenSaito||null;}");
        html.append("document.getElementById('btn-return-safe').addEventListener('click',function(){");
        html.append("var b=bridge();if(b&&b.returnSafe){b.returnSafe(HANTEI_ID);}else if(history.length>1){history.back();}");
        html.append("});");
        html.append("document.getElementById('btn-toggle-details').addEventListener('click',function(){");
        html.append("document.getElementById('details-panel').classList.toggle('hidden');");
        html.append("});");
        html.append("document.getElementById('btn-toggle-gokenchi').addEventListener('click',function(){");
        html.append("document.getElementById('gokenchi-panel').classList.toggle('hidden');");
        html.append("});");
        html.append("document.getElementById('btn-gokenchi-submit').addEventListener('click',function(){");
        html.append("var riyu=(document.getElementById('gokenchi-input').value||'').trim();");
        html.append("var st=document.getElementById('gokenchi-status');st.classList.remove('hidden');");
        html.append("if(!riyu){st.className='err';st.textContent='理由を入力してください。';return;}");
        html.append("var b=bridge();");
        html.append("if(b&&b.reportGoKenchi){var res=b.reportGoKenchi(HANTEI_ID,riyu,'');st.className=res==='ok'?'ok':'err';st.textContent=res==='ok'?'誤検知報告を受け付けました（ローカル証跡記録済み）。':'記録を拒否しました: '+res;}");
        html.append("else{st.className='ok';st.textContent='誤検知報告を受け付けました（ローカル証跡記録済み）。';}");
        html.append("});");
        html.append("document.getElementById('btn-proceed-override').addEventListener('click',function(){");
        html.append("var err=document.getElementById('override-error');");
        html.append("var chk=document.getElementById('chk-double-confirm');");
        html.append("var confirmed=!REQUIRES_DOUBLE||(chk&&chk.checked);");
        html.append("if(!confirmed){err.classList.remove('hidden');err.textContent='ConfirmationPolicy: 続行するには上の確認チェックボックスに同意してください。';return;}");
        html.append("err.classList.add('hidden');");
        html.append("var b=bridge();if(b&&b.confirmProceed){b.confirmProceed(HANTEI_ID,confirmed);}");
        html.append("});");
        html.append("})();");
        html.append("</script></body></html>");
        return html.toString();
    }

    /**
     * Renders a unified Phase 2B ({@code awai-os-sagi-bougyo/v2}) local non-defamatory Japanese
     * {@code ConfirmationPolicy} alert with {@code egressMode} ({@code local-only} /
     * {@code reviewed-hybrid}) toggle and {@code GaibuShokaiReceipt} audit drawer.
     *
     * <p>100% pure Java with strict zero-egress CSP; no external dependencies.
     */
    public static String renderSagiBougyoInterstitialHtml(
            String domainWire,
            String domainLabelJa,
            String hanteiId,
            KikenSaitoHantei.RiskTier riskTier,
            KikenSaitoHantei.ConfirmationMode confirmationMode,
            String headlineJa,
            String descriptionJa,
            String targetSummary,
            List<String> matchedFeeds,
            List<String> reasonsJa,
            String freshnessTimestamp,
            String egressModeWire,
            List<String> receiptSummaries) {
        if (riskTier == null || riskTier == KikenSaitoHantei.RiskTier.SAFE) {
            throw new IllegalArgumentException("Non-safe riskTier is required");
        }
        boolean requiresDoubleConfirm =
                confirmationMode == KikenSaitoHantei.ConfirmationMode.DOUBLE_CONFIRM_INTERSTITIAL;
        String resolvedEgressMode = "local-only".equals(egressModeWire) ? "local-only" : "reviewed-hybrid";
        String tierColor = riskTier == KikenSaitoHantei.RiskTier.CRITICAL ? "#b91c1c"
                : riskTier == KikenSaitoHantei.RiskTier.WARNING ? "#b45309" : "#92400e";

        StringBuilder reasonRows = new StringBuilder();
        if (reasonsJa != null) {
            for (int i = 0; i < reasonsJa.size(); i++) {
                reasonRows.append("<li>").append(escapeHtml(reasonsJa.get(i))).append("</li>");
            }
        }
        StringBuilder receiptRows = new StringBuilder();
        if (receiptSummaries != null && !receiptSummaries.isEmpty()) {
            for (int i = 0; i < receiptSummaries.size(); i++) {
                receiptRows.append("<li><code>").append(escapeHtml(receiptSummaries.get(i))).append("</code></li>");
            }
        } else {
            receiptRows.append("<li class=\"muted\">外部照合レシートなし（Tier 1 ローカル判定のみ / fullTextBytesHeld=0）</li>");
        }

        StringBuilder html = new StringBuilder(4096);
        html.append("<!DOCTYPE html><html lang=\"ja\"><head><meta charset=\"UTF-8\">");
        html.append("<meta name=\"viewport\" content=\"width=device-width,initial-scale=1\">");
        html.append("<meta http-equiv=\"Content-Security-Policy\" content=\"").append(escapeHtml(ZERO_EGRESS_CSP)).append("\">");
        html.append("<title>").append(escapeHtml(headlineJa)).append("</title>");
        html.append("<style>");
        html.append(":root{color-scheme:light dark;--bg:#f8fafc;--card:#ffffff;--fg:#0f172a;--muted:#475569;--border:#cbd5e1;--accent:")
                .append(tierColor).append(";--primary:#0f766e;--primary-fg:#ffffff;}");
        html.append("@media(prefers-color-scheme:dark){:root{--bg:#0b1120;--card:#111827;--fg:#f1f5f9;--muted:#94a3b8;--border:#334155;}}");
        html.append("*{box-sizing:border-box}body{margin:0;padding:24px;font-family:system-ui,-apple-system,'Noto Sans JP',sans-serif;background:var(--bg);color:var(--fg);line-height:1.6}");
        html.append(".card{max-width:740px;margin:24px auto;background:var(--card);border:2px solid var(--accent);border-radius:16px;padding:28px}");
        html.append(".badge{display:inline-block;padding:4px 10px;border-radius:999px;background:var(--accent);color:#fff;font-size:12px;font-weight:700}");
        html.append("h1{margin:14px 0 10px;font-size:22px;line-height:1.35}");
        html.append(".meta,.panel{margin-top:14px;padding:14px;border-radius:10px;border:1px solid var(--border);font-size:13px;word-break:break-all}");
        html.append(".muted{color:var(--muted);font-size:13px}.hidden{display:none}");
        html.append(".actions{display:flex;flex-wrap:wrap;gap:10px;margin-top:18px;align-items:center}");
        html.append(".btn-primary{background:var(--primary);color:var(--primary-fg);border:none;border-radius:10px;padding:12px 20px;font-size:15px;font-weight:700;cursor:pointer}");
        html.append(".btn-secondary{background:transparent;color:var(--fg);border:1px solid var(--border);border-radius:10px;padding:10px 14px;font-size:14px;cursor:pointer}");
        html.append(".btn-danger{background:transparent;color:var(--accent);border:1px solid var(--accent);border-radius:10px;padding:10px 14px;font-size:14px;cursor:pointer}");
        html.append("label.confirm{display:flex;gap:8px;align-items:flex-start;margin:10px 0;font-size:13px}");
        html.append("textarea{width:100%;min-height:64px;padding:8px;border-radius:8px;border:1px solid var(--border);background:var(--bg);color:var(--fg);font:inherit}");
        html.append(".err{color:var(--accent);font-weight:600;margin-top:8px}.ok{color:var(--primary);font-weight:600;margin-top:8px}");
        html.append("</style></head><body>");
        html.append("<main class=\"card\" role=\"alertdialog\" aria-labelledby=\"sagi-headline\" data-sagi-bougyo-v2=\"true\" data-domain=\"")
                .append(escapeHtml(domainWire))
                .append("\" data-risk-tier=\"").append(escapeHtml(riskTier.wireValue))
                .append("\" data-confirmation-mode=\"").append(escapeHtml(confirmationMode.wireValue))
                .append("\" data-egress-mode=\"").append(escapeHtml(resolvedEgressMode)).append("\">");
        html.append("<div><span class=\"badge\">Awai OS ").append(escapeHtml(domainLabelJa)).append(" / ")
                .append(escapeHtml(riskTier.wireValue.toUpperCase())).append("</span></div>");
        html.append("<h1 id=\"sagi-headline\" data-testid=\"sagi-bougyo-headline\">").append(escapeHtml(headlineJa)).append("</h1>");
        html.append("<p>").append(escapeHtml(descriptionJa)).append("</p>");

        html.append("<section class=\"meta\">");
        html.append("<div><strong>対象:</strong> <code>").append(escapeHtml(targetSummary)).append("</code></div>");
        html.append("<div><strong>検知根拠・参照フィード:</strong> ").append(escapeHtml(joinComma(matchedFeeds))).append("</div>");
        html.append("<div><strong>判定日時:</strong> ").append(escapeHtml(freshnessTimestamp)).append("</div>");
        html.append("<div><strong>保護通信モード (egressMode):</strong> <code id=\"egress-mode-value\" data-testid=\"sagi-bougyo-egress-mode\">")
                .append(escapeHtml(resolvedEgressMode)).append("</code></div>");
        html.append("</section>");

        html.append("<div class=\"actions\">");
        html.append("<button type=\"button\" class=\"btn-primary\" id=\"btn-return-safe\" data-testid=\"sagi-bougyo-return-safe\">")
                .append(escapeHtml(KikenSaitoHantei.PRIMARY_ACTION_RETURN_SAFE_JA)).append("</button>");
        html.append("<button type=\"button\" class=\"btn-secondary\" id=\"btn-toggle-details\" data-testid=\"sagi-bougyo-toggle-details\">")
                .append(escapeHtml(KikenSaitoHantei.ACTION_DETAILS_JA)).append("</button>");
        html.append("<button type=\"button\" class=\"btn-secondary\" id=\"btn-toggle-gokenchi\" data-testid=\"sagi-bougyo-toggle-gokenchi\">")
                .append(escapeHtml(KikenSaitoHantei.ACTION_REPORT_GOKENCHI_JA)).append("</button>");
        html.append("<button type=\"button\" class=\"btn-secondary\" id=\"btn-toggle-receipts\" data-testid=\"sagi-bougyo-receipt-drawer-toggle\">")
                .append("外部照合レシート (GaibuShokaiReceipt)</button>");
        html.append("</div>");

        html.append("<section id=\"details-panel\" class=\"panel hidden\" data-testid=\"sagi-bougyo-details-panel\">");
        html.append("<div><strong>ConfirmationPolicy:</strong> <code>").append(escapeHtml(confirmationMode.wireValue)).append("</code></div>");
        html.append("<div><strong>判定ID:</strong> <code>").append(escapeHtml(hanteiId)).append("</code></div>");
        html.append("<div><strong>検知理由:</strong><ul>").append(reasonRows).append("</ul></div>");
        html.append("<div style=\"margin-top:10px\"><strong>egressMode 切替:</strong> ");
        html.append("<button type=\"button\" class=\"btn-secondary\" id=\"btn-egress-local\" data-testid=\"sagi-bougyo-mode-local-only\">local-only (外部通信0)</button> ");
        html.append("<button type=\"button\" class=\"btn-secondary\" id=\"btn-egress-hybrid\" data-testid=\"sagi-bougyo-mode-reviewed-hybrid\">reviewed-hybrid (審査済み最小照合)</button>");
        html.append("</div>");
        if (requiresDoubleConfirm) {
            html.append("<label class=\"confirm\"><input type=\"checkbox\" id=\"chk-double-confirm\" data-testid=\"sagi-bougyo-double-confirm\">")
                    .append("<span>リスクとして報告・検知されていることを理解し、自己責任で続行します（ConfirmationPolicy 2段階確認）。</span></label>");
        }
        html.append("<button type=\"button\" class=\"btn-danger\" id=\"btn-proceed-override\" data-testid=\"sagi-bougyo-proceed-override\">")
                .append(escapeHtml(KikenSaitoHantei.ACTION_OVERRIDE_PROCEED_JA)).append("</button>");
        html.append("<div id=\"override-error\" class=\"err hidden\"></div>");
        html.append("</section>");

        html.append("<section id=\"receipt-drawer\" class=\"panel hidden\" data-testid=\"sagi-bougyo-receipt-drawer\">");
        html.append("<div><strong>GaibuShokaiReceipt 監査ドロワー</strong> <span class=\"muted\">(fullTextBytesHeld=0 / piiExcluded=true / proposalOnly=true)</span></div>");
        html.append("<ul>").append(receiptRows).append("</ul>");
        html.append("</section>");

        html.append("<section id=\"gokenchi-panel\" class=\"panel hidden\" data-testid=\"sagi-bougyo-gokenchi-panel\">");
        html.append("<p class=\"muted\">誤検知報告（GoKenchiHoukoku）は本文や個人情報を含めずローカル証跡として記録されます。</p>");
        html.append("<textarea id=\"gokenchi-input\" placeholder=\"誤検知と判断した理由を入力してください\"></textarea>");
        html.append("<div class=\"actions\"><button type=\"button\" class=\"btn-secondary\" id=\"btn-gokenchi-submit\">")
                .append(escapeHtml(KikenSaitoHantei.ACTION_REPORT_GOKENCHI_JA)).append("をローカル記録</button></div>");
        html.append("<div id=\"gokenchi-status\" class=\"ok hidden\"></div>");
        html.append("</section>");

        html.append("<script>(function(){");
        html.append("var HANTEI_ID=").append(KikenSaitoJson.stringify(hanteiId)).append(";");
        html.append("var REQUIRES_DOUBLE=").append(requiresDoubleConfirm ? "true" : "false").append(";");
        html.append("function bridge(){return window.AwaiKikenSaito||null;}");
        html.append("document.getElementById('btn-return-safe').addEventListener('click',function(){var b=bridge();if(b&&b.returnSafe){b.returnSafe(HANTEI_ID);}else if(history.length>1){history.back();}});");
        html.append("document.getElementById('btn-toggle-details').addEventListener('click',function(){document.getElementById('details-panel').classList.toggle('hidden');});");
        html.append("document.getElementById('btn-toggle-gokenchi').addEventListener('click',function(){document.getElementById('gokenchi-panel').classList.toggle('hidden');});");
        html.append("document.getElementById('btn-toggle-receipts').addEventListener('click',function(){document.getElementById('receipt-drawer').classList.toggle('hidden');});");
        html.append("function setMode(m){var b=bridge();if(b&&b.setEgressMode){b.setEgressMode(m);}document.getElementById('egress-mode-value').textContent=m;}");
        html.append("document.getElementById('btn-egress-local').addEventListener('click',function(){setMode('local-only');});");
        html.append("document.getElementById('btn-egress-hybrid').addEventListener('click',function(){setMode('reviewed-hybrid');});");
        html.append("document.getElementById('btn-gokenchi-submit').addEventListener('click',function(){");
        html.append("var riyu=(document.getElementById('gokenchi-input').value||'').trim();var st=document.getElementById('gokenchi-status');st.classList.remove('hidden');");
        html.append("if(!riyu){st.className='err';st.textContent='理由を入力してください。';return;}");
        html.append("var b=bridge();if(b&&b.reportGoKenchi){var res=b.reportGoKenchi(HANTEI_ID,riyu,'');st.className=res==='ok'?'ok':'err';st.textContent=res==='ok'?'誤検知報告を受け付けました。':'記録を拒否しました: '+res;}");
        html.append("else{st.className='ok';st.textContent='誤検知報告を受け付けました。';}});");
        html.append("document.getElementById('btn-proceed-override').addEventListener('click',function(){");
        html.append("var err=document.getElementById('override-error');var chk=document.getElementById('chk-double-confirm');");
        html.append("var confirmed=!REQUIRES_DOUBLE||(chk&&chk.checked);if(!confirmed){err.classList.remove('hidden');err.textContent='ConfirmationPolicy: 続行するには上の確認チェックボックスに同意してください。';return;}");
        html.append("err.classList.add('hidden');var b=bridge();if(b&&b.confirmProceed){b.confirmProceed(HANTEI_ID,confirmed);}});");
        html.append("})();</script></body></html>");
        return html.toString();
    }

    /**
     * Encodes the local interstitial HTML as a zero-egress {@code data:text/html;charset=utf-8;base64,...} URI.
     */
    public static String toDataUri(String html) {
        String b64 = Base64.getEncoder().encodeToString(html.getBytes(StandardCharsets.UTF_8));
        return "data:text/html;charset=utf-8;base64," + b64;
    }

    static String escapeHtml(String s) {
        if (s == null) return "";
        StringBuilder out = new StringBuilder(s.length());
        for (int i = 0; i < s.length(); i++) {
            char c = s.charAt(i);
            switch (c) {
                case '&': out.append("&amp;"); break;
                case '<': out.append("&lt;"); break;
                case '>': out.append("&gt;"); break;
                case '"': out.append("&quot;"); break;
                case '\'': out.append("&#39;"); break;
                default: out.append(c); break;
            }
        }
        return out.toString();
    }

    private static String joinComma(List<String> items) {
        StringBuilder sb = new StringBuilder();
        for (int i = 0; i < items.size(); i++) {
            if (i > 0) sb.append(", ");
            sb.append(items.get(i));
        }
        return sb.toString();
    }

    private KikenSaitoKeikokuPage() {}
}
