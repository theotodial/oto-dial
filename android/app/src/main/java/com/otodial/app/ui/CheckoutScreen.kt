package com.otodial.app.ui

import android.annotation.SuppressLint
import android.content.Intent
import android.graphics.Bitmap
import android.net.Uri
import android.webkit.CookieManager
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.activity.compose.BackHandler
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import com.otodial.app.BuildConfig
import com.otodial.app.data.CheckoutUrls

enum class BrowserPurpose { CHECKOUT, PORTAL, INVOICE, PAGE }

/**
 * The in-app secure browser (no external browser, ever). Used for Stripe Checkout (cards, 3-D Secure challenges,
 * Link), the Stripe billing portal, hosted invoices, and Otodial's Terms/Privacy pages.
 *
 * Stripe's success_url / cancel_url point at {FRONTEND_URL}/billing?success=… / ?cancel=… (stripeCheckoutRoutes.js);
 * those navigations are intercepted (shouldOverrideUrlLoading + onPageStarted for server redirects) and end the screen
 * with [onResult] instead of loading the web billing page.
 */
@SuppressLint("SetJavaScriptEnabled")
@Composable
fun InAppBrowser(
    url: String, title: String, purpose: BrowserPurpose, onClose: () -> Unit, onResult: (CheckoutUrls.Action, String) -> Unit,
    previewProgress: Float? = null,
) {
    val o = Oto.c
    var progress by remember { mutableFloatStateOf(previewProgress ?: 0.1f) }
    var current by remember { mutableStateOf(url) }
    var pageTitle by remember { mutableStateOf<String?>(null) }
    var failed by remember { mutableStateOf<String?>(null) }
    var webView by remember { mutableStateOf<WebView?>(null) }
    var finished by remember { mutableStateOf(false) }
    var confirmLeave by remember { mutableStateOf(false) }
    val preview = previewProgress != null
    fun finish(a: CheckoutUrls.Action, u: String) { if (!finished) { finished = true; onResult(a, u) } }
    val askBeforeLeaving = purpose == BrowserPurpose.CHECKOUT

    BackHandler {
        val w = webView
        if (w != null && w.canGoBack()) w.goBack()
        else if (askBeforeLeaving) confirmLeave = true else onClose()
    }

    Column(Modifier.fillMaxSize().background(o.bg)) {
        // Secure top bar: close, lock + page title + host, refresh.
        Row(Modifier.fillMaxWidth().background(o.card).statusBarsPadding().padding(horizontal = 10.dp, vertical = 8.dp), verticalAlignment = Alignment.CenterVertically) {
            IconTile(Icons.Rounded.Close, "Close", { if (askBeforeLeaving && !finished) confirmLeave = true else onClose() }, bg = o.cardAlt)
            Spacer(Modifier.width(12.dp))
            Column(Modifier.weight(1f)) {
                Text(pageTitle?.takeIf { it.isNotBlank() && !it.startsWith("http") } ?: title, style = MaterialTheme.typography.titleMedium, color = o.ink, maxLines = 1, overflow = TextOverflow.Ellipsis)
                Row(verticalAlignment = Alignment.CenterVertically) {
                    val secure = CheckoutUrls.isSecure(current)
                    Icon(if (secure) Icons.Rounded.Lock else Icons.Rounded.LockOpen, if (secure) "Secure connection" else "Not secure", tint = if (secure) o.success else o.warn, modifier = Modifier.size(12.dp))
                    Spacer(Modifier.width(4.dp))
                    Text(CheckoutUrls.host(current).ifBlank { "otodial.com" }, style = MaterialTheme.typography.bodySmall, color = o.inkMuted, maxLines = 1)
                }
            }
            IconTile(Icons.Rounded.Refresh, "Reload", { failed = null; webView?.reload() }, bg = o.cardAlt, size = 40.dp)
        }
        Box(Modifier.fillMaxWidth().height(3.dp).background(o.card)) {
            if (progress < 1f) LinearProgressIndicator(progress = { progress.coerceIn(0.05f, 1f) }, modifier = Modifier.fillMaxSize(), color = o.brand, trackColor = Color.Transparent,
                gapSize = 0.dp, drawStopIndicator = {})
        }
        Box(Modifier.weight(1f).fillMaxWidth()) {
            if (preview) CheckoutSkeleton()
            else AndroidView(factory = { ctx ->
                WebView(ctx).apply {
                    webView = this
                    settings.javaScriptEnabled = true            // Stripe Checkout + 3DS need JS
                    settings.domStorageEnabled = true            // Stripe stores session state in localStorage
                    settings.databaseEnabled = true
                    settings.loadWithOverviewMode = true
                    settings.useWideViewPort = true
                    settings.setSupportMultipleWindows(false)    // window.open / target=_blank stay in this view
                    settings.javaScriptCanOpenWindowsAutomatically = true
                    settings.mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
                    settings.allowFileAccess = false
                    settings.allowContentAccess = false
                    settings.userAgentString = settings.userAgentString + " OtodialAndroid/" + BuildConfig.VERSION_NAME
                    CookieManager.getInstance().setAcceptCookie(true)
                    CookieManager.getInstance().setAcceptThirdPartyCookies(this, true) // 3-D Secure issuer frames
                    webChromeClient = object : WebChromeClient() {
                        override fun onProgressChanged(view: WebView?, newProgress: Int) { progress = newProgress / 100f }
                        override fun onReceivedTitle(view: WebView?, t: String?) { pageTitle = t }
                    }
                    webViewClient = object : WebViewClient() {
                        override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean = route(view, request.url.toString())
                        override fun onPageStarted(view: WebView, u: String, favicon: Bitmap?) {
                            current = u
                            when (val a = CheckoutUrls.classify(u)) {
                                CheckoutUrls.Action.SUCCESS, CheckoutUrls.Action.CANCEL, CheckoutUrls.Action.RETURNED -> if (purpose != BrowserPurpose.PAGE) { view.stopLoading(); finish(a, u) }
                                else -> {}
                            }
                        }
                        override fun onPageFinished(view: WebView, u: String) { current = u; progress = 1f }
                        override fun onReceivedError(view: WebView, request: WebResourceRequest, error: android.webkit.WebResourceError) {
                            if (request.isForMainFrame) failed = "This page couldn't load. Check your connection and tap reload."
                        }
                        private fun route(view: WebView, u: String): Boolean = when (val a = CheckoutUrls.classify(u)) {
                            CheckoutUrls.Action.STAY -> false
                            CheckoutUrls.Action.SUCCESS, CheckoutUrls.Action.CANCEL, CheckoutUrls.Action.RETURNED ->
                                if (purpose == BrowserPurpose.PAGE) false else { finish(a, u); true }
                            CheckoutUrls.Action.EXTERNAL_APP -> {
                                // Bank / wallet app hand-offs (intent:, upi:, bank schemes). Never a browser.
                                try {
                                    val i = if (u.startsWith("intent:")) Intent.parseUri(u, Intent.URI_INTENT_SCHEME) else Intent(Intent.ACTION_VIEW, Uri.parse(u))
                                    i.addCategory(Intent.CATEGORY_BROWSABLE); i.component = null; i.selector = null
                                    view.context.startActivity(i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
                                } catch (_: Exception) {}
                                true
                            }
                            CheckoutUrls.Action.BLOCK -> true
                        }
                    }
                    loadUrl(url)
                }
            }, modifier = Modifier.fillMaxSize(), onRelease = { it.stopLoading(); it.destroy(); webView = null })
            failed?.let {
                Column(Modifier.fillMaxSize().background(o.bg).padding(32.dp), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.Center) {
                    Icon(Icons.Rounded.CloudOff, null, tint = o.inkMuted, modifier = Modifier.size(42.dp))
                    Spacer(Modifier.height(12.dp))
                    Text(it, style = MaterialTheme.typography.bodyLarge, color = o.inkSoft, textAlign = TextAlign.Center)
                    Spacer(Modifier.height(16.dp))
                    SecondaryButton("Try again", { failed = null; webView?.reload() })
                }
            }
        }
        if (purpose == BrowserPurpose.CHECKOUT || purpose == BrowserPurpose.PORTAL) {
            Row(Modifier.fillMaxWidth().background(o.card).navigationBarsPadding().padding(horizontal = 16.dp, vertical = 9.dp), horizontalArrangement = Arrangement.Center, verticalAlignment = Alignment.CenterVertically) {
                Icon(Icons.Rounded.VerifiedUser, null, tint = o.success, modifier = Modifier.size(14.dp))
                Spacer(Modifier.width(6.dp))
                Text("Secured by Stripe · Otodial never sees your card", style = MaterialTheme.typography.bodySmall, color = o.inkMuted, maxLines = 1, overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f, fill = false))
            }
        }
    }
    if (confirmLeave) AlertDialog(onDismissRequest = { confirmLeave = false }, containerColor = o.card,
        title = { Text("Leave checkout?", color = o.ink) },
        text = { Text("Your payment hasn't been completed. You can come back to it anytime from Plans & billing.", color = o.inkSoft) },
        confirmButton = { TextButton({ confirmLeave = false; onClose() }) { Text("Leave", color = o.danger) } },
        dismissButton = { TextButton({ confirmLeave = false }) { Text("Stay", color = o.ink) } })
}

/** What screenshots (and slow networks) show before Stripe paints: a calm checkout skeleton. */
@Composable
private fun CheckoutSkeleton() {
    val o = Oto.c
    Column(Modifier.fillMaxSize().background(if (o.dark) o.bg else Color(0xFFFFFFFF)).padding(22.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Box(Modifier.size(36.dp).clip(Squircle).background(Brand.Ink), contentAlignment = Alignment.Center) { LogoMark(30.dp) }
            Spacer(Modifier.width(10.dp))
            Text("Otodial", style = MaterialTheme.typography.titleMedium, color = o.ink)
        }
        Spacer(Modifier.height(22.dp))
        Text("Subscribe to Super Plan", style = MaterialTheme.typography.bodyLarge, color = o.inkSoft)
        Text("$29.99 per month", style = MaterialTheme.typography.headlineMedium, color = o.ink)
        Spacer(Modifier.height(26.dp))
        listOf("Email", "Card information", "Cardholder name", "Country or region").forEach { l ->
            Text(l, style = MaterialTheme.typography.labelLarge, color = o.inkSoft)
            Spacer(Modifier.height(6.dp))
            Box(Modifier.fillMaxWidth().height(if (l == "Card information") 88.dp else 46.dp).clip(RoundedCornerShape(10.dp)).background(o.cardAlt))
            Spacer(Modifier.height(16.dp))
        }
        Spacer(Modifier.height(6.dp))
        Box(Modifier.fillMaxWidth().height(50.dp).clip(RoundedCornerShape(10.dp)).background(Brand.gradient), contentAlignment = Alignment.Center) {
            Text("Subscribe", color = Color.White, style = MaterialTheme.typography.labelLarge)
        }
        Spacer(Modifier.height(14.dp))
        Text("Powered by Stripe", style = MaterialTheme.typography.bodySmall, color = o.inkMuted, textAlign = TextAlign.Center, modifier = Modifier.fillMaxWidth())
    }
}

/** Shown after Stripe returns: waits for the webhook to activate the plan, then confirms. */
@Composable
fun PaymentResultScreen(kind: String, state: Int, planName: String?, onDone: () -> Unit, onRetry: () -> Unit) {
    // state: 0 = activating, 1 = active, 2 = still pending (webhook slow), 3 = cancelled
    val o = Oto.c
    Column(Modifier.fillMaxSize().background(o.bg).systemBarsPadding().padding(28.dp), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.Center) {
        when (state) {
            0 -> { CircularProgressIndicator(color = o.brand, strokeWidth = 3.dp, modifier = Modifier.size(64.dp)) }
            1 -> HaloIcon(Icons.Rounded.Check, 88.dp, success = true)
            2 -> HaloIcon(Icons.Rounded.HourglassTop, 88.dp)
            else -> HaloIcon(Icons.Rounded.Close, 88.dp)
        }
        Spacer(Modifier.height(26.dp))
        Text(when (state) {
            0 -> "Confirming your payment…"
            1 -> if (kind == "wallet") "Wallet topped up" else if (kind == "addon") "Top-up added" else "You're on " + (planName ?: "your new plan")
            2 -> "Payment received"
            else -> "Checkout cancelled"
        }, style = MaterialTheme.typography.headlineMedium, color = o.ink, textAlign = TextAlign.Center)
        Spacer(Modifier.height(10.dp))
        Text(when (state) {
            0 -> "Stripe confirmed your checkout. We're activating it on your account."
            1 -> if (kind == "wallet") "Your wallet balance is ready for SMS and extra numbers." else if (kind == "addon") "Your purchase is ready to use." else "Your plan is active. Next, pick your Otodial number."
            2 -> "Activation is taking a little longer than usual. It will appear automatically within a few minutes."
            else -> if (kind == "wallet") "No charge was made. You can top up your wallet whenever you're ready." else "No charge was made. You can pick a plan whenever you're ready."
        }, style = MaterialTheme.typography.bodyLarge, color = o.inkSoft, textAlign = TextAlign.Center)
        Spacer(Modifier.height(30.dp))
        AnimatedVisibility(state != 0, enter = fadeIn(), exit = fadeOut()) {
            Column {
                PrimaryButton(if (state == 3) (if (kind == "wallet") "Back to wallet" else "Back to plans") else "Continue", onDone)
                if (state == 2) { Spacer(Modifier.height(10.dp)); SecondaryButton("Check again", onRetry) }
            }
        }
    }
}
