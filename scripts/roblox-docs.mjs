/**
 * Roblox's API reference, as tilua documentation tags.
 *
 * The prose is Roblox's Creator Documentation, read from the `api-docs/en-us.json`
 * that Roblox-Client-Tracker builds out of it: one entry per symbol, such as
 * `@roblox/globaltype/Instance.FindFirstChild`, with HTML in it.
 */

const SITE = "https://create.roblox.com/docs/"

const ENTITIES = { lt: "<", gt: ">", amp: "&", quot: '"', nbsp: " ", times: "×", deg: "°", mdash: "—", ndash: "–", sup2: "²", sup3: "³" }

/** The reference's HTML as the Markdown a hover shows. */
export function markdown(html) {
    const code = []
    const keep = text => `\u0000${code.push(text) - 1}\u0000`
    const decode = text => text.replace(/&(#?\w+);/g, (all, name) => (name[0] === "#" ? String.fromCodePoint(Number(name.slice(1))) : ENTITIES[name] ?? all))
    const inline = text => text.replace(/<[^>]*>/g, "").trim()

    return decode(html
        .replace(/<pre[^>]*>(?:<code[^>]*>)?([\s\S]*?)(?:<\/code>)?<\/pre>/g, (_, body) => keep(`\n\`\`\`\n${decode(body).trim()}\n\`\`\`\n`))
        .replace(/<code[^>]*>([\s\S]*?)<\/code>/g, (_, body) => keep(`\`${decode(inline(body))}\``))
        .replace(/<table[^>]*>([\s\S]*?)<\/table>/g, (_, body) => {
            const rows = [...body.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/g)].map(row =>
                [...row[1].matchAll(/<t[hd][^>]*>([\s\S]*?)<\/t[hd]>/g)].map(cell => inline(cell[1]).replace(/\s*\n\s*/g, " ").replace(/\|/g, "\\|")))
            if (!rows.length) return ""
            const row = cells => `| ${cells.join(" | ")} |`
            return `\n\n${[row(rows[0]), row(rows[0].map(() => "---")), ...rows.slice(1).map(row)].join("\n")}\n\n`
        })
        .replace(/<img[^>]*>/g, "")
        .replace(/<a [^>]*href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/g, (_, href, text) => {
            const url = /^https?:/.test(href) ? href : /^(\.\.\/)+/.test(href) ? SITE + href.replace(/^(\.\.\/)+/, "").replace(/\.md(?=#|$)/, "") : undefined
            return url ? `[${text}](${url})` : text
        })
        .replace(/<\/?strong>/g, "**")
        .replace(/<\/?em>/g, "*")
        .replace(/<br\s*\/?>/g, "\n")
        .replace(/<li[^>]*>\s*/g, "\n- ")
        .replace(/<\/(ul|ol|p)>/g, "\n\n")
        // Only tags: `a < b` in the prose is not one.
        .replace(/<\/?[a-z][^<>]*>/g, ""))
        .replace(/\u0000(\d+)\u0000/g, (_, i) => code[i])
        .replace(/\u0000(\d+)\u0000/g, (_, i) => code[i])
        .replace(/[ \t]+$/gm, "")
        .replace(/\n{3,}/g, "\n\n")
        .trim()
}

/** A tag with its text, in the comment form that holds it. */
function tag(head, text, pad) {
    if (!text.includes("\n") && !/^\[=*\[/.test(text)) return `${head} --${text}`
    let level = ""
    while (text.includes(`]${level}]`) || text.endsWith(`]${level}`)) level += "="
    const body = text.split("\n").map(l => (l ? `${pad}    ${l}` : "")).join("\n")
    return `${head} --[${level}[\n${body}\n${pad}]${level}]`
}

/** The reference opens what it deprecates with a line saying so. */
const DEPRECATED = /^\*\*Deprecated:?\*\*:?[ \t]*([^\n]*)/

const REPLACED_BY = /(?<!not )(?:superseded by|replaced (?:by|with)|in favou?r of(?: using)?|recommended to use|\buse)\s+(?:the\s+|new\s+)?(?:`([^`]+)`|\*\*([^*]+)\*\*|\[`?([^\]`]+)`?\]\()/gi

/** What the deprecation says to use instead, when it names one thing that
 *  `resolve` knows. "Use `a` along with `b`" names no one replacement. */
function replacementIn(why, resolve) {
    if (/[`*)] (?:along with|together with|with|and|or) [`*[]/.test(why)) return undefined
    const found = new Set([...why.matchAll(REPLACED_BY)].flatMap(m => resolve(m[1] ?? m[2] ?? m[3]) ?? []))
    return found.size === 1 ? [...found][0] : undefined
}

export function createDocs(entries) {
    const counts = { desc: 0, param: 0, returns: 0, deprecated: 0 }
    const find = key => entries[`@roblox/${key}`] ?? entries[`@luau/${key}`]
    const textOf = ref => markdown(entries[ref]?.documentation ?? "")

    /** An overloaded function is one declaration here, so its overloads'
     *  texts are one description. */
    const describe = entry => {
        if (!entry.overloads) return markdown(entry.documentation ?? "")
        const all = Object.entries(entry.overloads).map(([type, ref]) => [type, textOf(ref)]).filter(([, text]) => text)
        if (new Set(all.map(([, text]) => text)).size < 2) return all[0]?.[1] ?? ""
        return all.map(([type, text]) => `- \`${type}\`: ${text.replace(/\n+/g, " ")}`).join("\n")
    }

    /** The `@param` lines of `names`, the parameters as written here. The
     *  reference's names are not always the dump's, so a name that does not
     *  match is taken by position, where both count the same. */
    const paramTags = (entry, names, pad) => {
        const documented = (entry.params ?? []).filter(p => p.name !== "self")
        return names.flatMap((name, i) => {
            const found = documented.find(p => p.name.toLowerCase() === name.replace(/_$/, "").toLowerCase())
                ?? (documented.length === names.length ? documented[i] : undefined)
            const text = found ? textOf(found.documentation) : ""
            if (!text) return []
            counts.param++
            return [tag(`@param ${name}`, text, pad)]
        })
    }

    const returnsTag = (entry, resultNames, pad) => {
        const all = (entry.returns ?? []).map(textOf)
        const named = all.map((text, i) => ({ text, name: resultNames?.[i] })).filter(r => r.text)
        if (!named.length) return []
        counts.returns++
        const text = all.length === 1 ? named[0].text
            : named.map(r => `- ${r.name ? `\`${r.name}\`: ` : ""}${r.text.replace(/\n+/g, "\n  ")}`).join("\n")
        return [tag("@returns", text, pad)]
    }

    return {
        counts,
        /**
         * The tags of the symbol at `key`, each with `pad` after it, or nothing.
         * `params` names the parameters written, `returns` says whether there
         * is a result, `link` adds the reference page and `note` what this
         * library says on top. `deprecated` is what the dump says of it, and
         * `resolve` answers how `@deprecated` may name a replacement here.
         */
        lines(key, { pad = "", params = [], returns = false, resultNames, link = false, note, deprecated, resolve = () => undefined } = {}) {
            const entry = find(key) ?? {}
            let desc = [describe(entry), note].filter(Boolean).join("\n\n")
            const said = DEPRECATED.exec(desc)
            if (said) desc = desc.slice(said[0].length).trim()
            if (desc && link && entry.learn_more_link) desc += `\n\n[Learn more](${entry.learn_more_link})`
            const lines = []
            if (desc) {
                counts.desc++
                lines.push(tag("@desc", desc, pad))
            }
            lines.push(...paramTags(entry, params, pad))
            if (returns) lines.push(...returnsTag(entry, resultNames, pad))
            if (said || deprecated) {
                const use = deprecated?.use
                let why = said?.[1].trim() ?? ""
                const name = (use ? resolve(use) : undefined) ?? replacementIn(why, resolve)
                if (!why && use && !name) why = `Use \`${use}\`.`
                const head = name ? `@deprecated ${name}` : "@deprecated"
                counts.deprecated++
                lines.push(why ? tag(head, why, pad) : head)
            }
            return lines.map(l => `${l}\n${pad}`).join("")
        },
    }
}
