package com.otodial.app.data

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Matrix
import android.net.Uri
import android.util.Base64
import androidx.exifinterface.media.ExifInterface
import java.io.ByteArrayOutputStream

/**
 * Safe image prep for uploads: decode with inSampleSize (no OOM on 50 MP photos), honour EXIF rotation,
 * scale to a max edge and JPEG-compress under a byte budget, then emit a data: URL (what the web sends too).
 */
object Images {
    const val AVATAR_EDGE = 512
    const val DOC_EDGE = 1600
    const val SELFIE_EDGE = 960

    /** Largest power-of-two sample size that keeps the longest edge >= [maxEdge] (the final fit is by the longest edge). */
    fun sampleSize(w: Int, h: Int, maxEdge: Int): Int {
        if (w <= 0 || h <= 0 || maxEdge <= 0) return 1
        var s = 1
        val longest = maxOf(w, h)
        while (longest / (s * 2) >= maxEdge) s *= 2
        return s
    }

    /** Target size that fits inside a [maxEdge] square, keeping aspect ratio; never upscales. */
    fun fitInside(w: Int, h: Int, maxEdge: Int): Pair<Int, Int> {
        if (w <= 0 || h <= 0) return 0 to 0
        val longest = maxOf(w, h)
        if (longest <= maxEdge) return w to h
        val k = maxEdge.toDouble() / longest
        return maxOf(1, Math.round(w * k).toInt()) to maxOf(1, Math.round(h * k).toInt())
    }

    fun rotationFor(exif: Int): Int = when (exif) {
        ExifInterface.ORIENTATION_ROTATE_90, ExifInterface.ORIENTATION_TRANSPOSE -> 90
        ExifInterface.ORIENTATION_ROTATE_180 -> 180
        ExifInterface.ORIENTATION_ROTATE_270, ExifInterface.ORIENTATION_TRANSVERSE -> 270
        else -> 0
    }

    fun load(ctx: Context, uri: Uri, maxEdge: Int): Bitmap? = runCatching {
        val cr = ctx.contentResolver
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        cr.openInputStream(uri)?.use { BitmapFactory.decodeStream(it, null, bounds) }
        if (bounds.outWidth <= 0 || bounds.outHeight <= 0) return null
        val opts = BitmapFactory.Options().apply { inSampleSize = sampleSize(bounds.outWidth, bounds.outHeight, maxEdge) }
        val raw = cr.openInputStream(uri)?.use { BitmapFactory.decodeStream(it, null, opts) } ?: return null
        val rot = runCatching { cr.openInputStream(uri)?.use { rotationFor(ExifInterface(it).getAttributeInt(ExifInterface.TAG_ORIENTATION, ExifInterface.ORIENTATION_NORMAL)) } }.getOrNull() ?: 0
        prepare(raw, maxEdge, rot)
    }.getOrNull()

    /** Scales to [maxEdge] and applies [rotation] / [mirror]; recycles the source when a new bitmap was made. */
    fun prepare(src: Bitmap, maxEdge: Int, rotation: Int = 0, mirror: Boolean = false): Bitmap {
        val (tw, th) = fitInside(src.width, src.height, maxEdge)
        val m = Matrix()
        m.postScale(tw.toFloat() / src.width * (if (mirror) -1f else 1f), th.toFloat() / src.height)
        if (rotation != 0) m.postRotate(rotation.toFloat())
        if (m.isIdentity) return src
        val out = Bitmap.createBitmap(src, 0, 0, src.width, src.height, m, true)
        if (out !== src) src.recycle()
        return out
    }

    /** JPEG bytes no larger than [maxBytes] (steps quality down from [startQuality]). */
    fun jpeg(bmp: Bitmap, maxBytes: Int = 900_000, startQuality: Int = 86): ByteArray {
        var q = startQuality
        while (true) {
            val bos = ByteArrayOutputStream()
            bmp.compress(Bitmap.CompressFormat.JPEG, q, bos)
            val bytes = bos.toByteArray()
            if (bytes.size <= maxBytes || q <= 40) return bytes
            q -= 10
        }
    }

    fun dataUrl(bytes: ByteArray): String = "data:image/jpeg;base64," + Base64.encodeToString(bytes, Base64.NO_WRAP)

    fun toDataUrl(bmp: Bitmap, maxBytes: Int = 900_000): String = dataUrl(jpeg(bmp, maxBytes))

    /** Decodes a data: URL (the stored profilePicture) back to a bitmap for display. */
    fun decodeDataUrl(s: String?, maxEdge: Int = 256): Bitmap? = runCatching {
        if (s == null || !s.startsWith("data:image")) return null
        val b64 = s.substringAfter("base64,", "")
        if (b64.isEmpty()) return null
        val bytes = Base64.decode(b64, Base64.DEFAULT)
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
        BitmapFactory.decodeByteArray(bytes, 0, bytes.size, BitmapFactory.Options().apply { inSampleSize = sampleSize(bounds.outWidth, bounds.outHeight, maxEdge) })
    }.getOrNull()
}
