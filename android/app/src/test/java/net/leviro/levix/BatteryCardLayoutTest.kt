package net.leviro.levix

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.w3c.dom.Element
import org.w3c.dom.Node
import java.io.File
import javax.xml.parsers.DocumentBuilderFactory

/**
 * Shared ListRow text must stay legible at narrow widths and large font scales:
 * title and subtitle live in a weighted column without mid-word hyphenation,
 * and the status badge caps its width so it cannot starve the label column.
 * Gradle runs this with android/app as the working directory.
 */
class BatteryCardLayoutTest {
    private val document = DocumentBuilderFactory.newInstance().newDocumentBuilder().parse(layoutFile())

    @Test fun badgeCapsWidthOutsideTheWeightedColumn() {
        val column = document.documentElement.elements().single { it.attr("layout_weight") == "1" }
        val badge = elementById("rowBadge")
        assertTrue(!badge.hasAncestor(column))
        assertNotNull("rowBadge declares maxWidth", badge.attr("maxWidth"))
    }

    @Test fun titleAndSubtitleDoNotHyphenate() {
        val title = elementById("rowTitle")
        val subtitle = elementById("rowSubtitle")
        assertEquals("none", title.attr("hyphenationFrequency"))
        assertEquals("none", subtitle.attr("hyphenationFrequency"))
    }

    private fun elementById(id: String): Element {
        val found = document.documentElement.elements().filter { element ->
            val value = element.attr("id")
            value == "@+id/$id" || value == "@id/$id"
        }
        assertEquals("id $id", 1, found.size)
        return found.single()
    }

    private fun Element.elements(): List<Element> {
        val out = ArrayList<Element>()
        fun walk(node: Element) {
            out.add(node)
            val children = node.childNodes
            for (i in 0 until children.length) {
                val child = children.item(i)
                if (child is Element) walk(child)
            }
        }
        val children = childNodes
        for (i in 0 until children.length) {
            val child = children.item(i)
            if (child is Element) walk(child)
        }
        return out
    }

    private fun Element.hasAncestor(ancestor: Element): Boolean {
        var node: Node? = parentNode
        while (node != null) {
            if (node === ancestor) return true
            node = node.parentNode
        }
        return false
    }

    private fun Element.attr(name: String): String? {
        val prefixed = "android:$name"
        return when {
            hasAttribute(prefixed) -> getAttribute(prefixed)
            hasAttribute(name) -> getAttribute(name)
            else -> null
        }
    }

    private fun layoutFile(): File {
        val file = File("src/main/res/layout/view_list_row.xml")
        assertTrue(file.absolutePath, file.isFile)
        return file
    }
}
