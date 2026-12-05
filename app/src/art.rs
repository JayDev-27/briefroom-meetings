//! Briefroom's own emoji: small, flat, Google-colored illustrations drawn in SVG.

use dioxus::prelude::*;

#[component]
pub fn Art(name: &'static str, #[props(default)] class: &'static str) -> Element {
    let drawing = match name {
        // ----- Roles -----
        "product" => rsx! {
            circle { cx: "24", cy: "24", r: "20", fill: "#1A73E8" }
            circle { cx: "24", cy: "24", r: "15", fill: "#fff" }
            path { d: "M24 8.5v3M24 36.5v3M8.5 24h3M36.5 24h3", stroke: "#AECBFA", stroke_width: "2", stroke_linecap: "round" }
            path { d: "M24 12l4.2 12h-8.4z", fill: "#EA4335" }
            path { d: "M24 36l-4.2-12h8.4z", fill: "#AECBFA" }
            circle { cx: "24", cy: "24", r: "2.6", fill: "#1A73E8" }
        },
        "engineering" => rsx! {
            rect { x: "7", y: "9", width: "34", height: "24", rx: "3.5", fill: "#1E8E3E" }
            rect { x: "10", y: "12", width: "28", height: "18", rx: "2", fill: "#E6F4EA" }
            path { d: "M19 17.5l-3.5 3.5 3.5 3.5M29 17.5l3.5 3.5-3.5 3.5M25.6 16l-3.2 10", stroke: "#1E8E3E", stroke_width: "2.2", fill: "none", stroke_linecap: "round", stroke_linejoin: "round" }
            path { d: "M3 35h42l-3.5 4.5H6.5z", fill: "#81C995" }
        },
        "design" => rsx! {
            path { d: "M24 5C13 5 5 13.4 5 24c0 10 8 19 17.5 19 3.2 0 4.3-2.4 3-4.6-1.2-2 .2-4.4 3-4.4h5.3C40 34 43 29.6 43 23.6 43 13 34.6 5 24 5z", fill: "#FBBC04" }
            circle { cx: "15", cy: "21", r: "3.4", fill: "#EA4335" }
            circle { cx: "21.5", cy: "13", r: "3.4", fill: "#4285F4" }
            circle { cx: "31", cy: "13.5", r: "3.4", fill: "#34A853" }
            circle { cx: "36", cy: "22.5", r: "3.4", fill: "#A142F4" }
            circle { cx: "16", cy: "32", r: "3.6", fill: "#FEF7E0" }
        },
        "qa" => rsx! {
            path { d: "M19.5 8.5 16 4M28.5 8.5 32 4M10 26H5M43 26h-5M11 35l-4 3M37 35l4 3", stroke: "#3C4043", stroke_width: "2.2", stroke_linecap: "round" }
            circle { cx: "24", cy: "14", r: "7.5", fill: "#3C4043" }
            circle { cx: "21.2", cy: "12.5", r: "1.4", fill: "#fff" }
            circle { cx: "26.8", cy: "12.5", r: "1.4", fill: "#fff" }
            circle { cx: "24", cy: "29", r: "14", fill: "#EA4335" }
            path { d: "M24 15.5v27", stroke: "#3C4043", stroke_width: "2" }
            circle { cx: "17", cy: "25", r: "2.8", fill: "#3C4043" }
            circle { cx: "31", cy: "25", r: "2.8", fill: "#3C4043" }
            circle { cx: "18.5", cy: "34", r: "2.3", fill: "#3C4043" }
            circle { cx: "29.5", cy: "34", r: "2.3", fill: "#3C4043" }
            path { d: "M14 22a11 11 0 0 1 5-5", stroke: "#F6AEA9", stroke_width: "2", stroke_linecap: "round", fill: "none" }
        },
        "scrum" => rsx! {
            circle { cx: "24", cy: "24", r: "20", fill: "#FEF7E0" }
            path { d: "M13.5 22A11 11 0 0 1 32 15.5", stroke: "#F9AB00", stroke_width: "4.2", fill: "none", stroke_linecap: "round" }
            path { d: "M34.5 26A11 11 0 0 1 16 32.5", stroke: "#E37400", stroke_width: "4.2", fill: "none", stroke_linecap: "round" }
            path { d: "M33.5 9v7h-7", stroke: "#F9AB00", stroke_width: "4.2", fill: "none", stroke_linecap: "round", stroke_linejoin: "round" }
            path { d: "M14.5 39v-7h7", stroke: "#E37400", stroke_width: "4.2", fill: "none", stroke_linecap: "round", stroke_linejoin: "round" }
            circle { cx: "24", cy: "24", r: "3", fill: "#E37400" }
        },
        "sales" => rsx! {
            path { d: "M42 21a5 5 0 0 0-5-5h-2v7.5a8.5 8.5 0 0 1-8.5 8.5H19v1a5 5 0 0 0 5 5h9.5l7 5.5v-6.2A5 5 0 0 0 42 32z", fill: "#1A73E8" }
            path { d: "M5 11.5A5.5 5.5 0 0 1 10.5 6h17A5.5 5.5 0 0 1 33 11.5v11a5.5 5.5 0 0 1-5.5 5.5H16l-7.5 6.5v-7A5.5 5.5 0 0 1 5 22.5z", fill: "#12B5CB" }
            circle { cx: "13", cy: "17", r: "2.1", fill: "#fff" }
            circle { cx: "19", cy: "17", r: "2.1", fill: "#fff" }
            circle { cx: "25", cy: "17", r: "2.1", fill: "#fff" }
        },
        "notes" => rsx! {
            rect { x: "8", y: "6", width: "27", height: "36", rx: "4.5", fill: "#9334E6" }
            rect { x: "11.5", y: "10", width: "20", height: "28", rx: "2.2", fill: "#F3E8FD" }
            path { d: "M15.5 17h12M15.5 22.5h12M15.5 28h7", stroke: "#9334E6", stroke_width: "2.3", stroke_linecap: "round" }
            path { d: "M28.5 39.5l1.3-5.6 10.7-14.4 4.3 3.2-10.7 14.4z", fill: "#FBBC04" }
            path { d: "M40.5 19.5l2-2.7 4.3 3.2-2 2.7z", fill: "#EA4335" }
        },
        "exec" => rsx! {
            path { d: "M18 15v-3.5A3.5 3.5 0 0 1 21.5 8h5a3.5 3.5 0 0 1 3.5 3.5V15", stroke: "#3C4043", stroke_width: "3", fill: "none" }
            rect { x: "5", y: "14", width: "38", height: "26", rx: "5.5", fill: "#5F6368" }
            path { d: "M5 25h38", stroke: "#80868B", stroke_width: "2.4" }
            rect { x: "19.5", y: "21.5", width: "9", height: "7", rx: "2", fill: "#FBBC04" }
            path { d: "M9 18h8", stroke: "#9AA0A6", stroke_width: "2", stroke_linecap: "round" }
        },
        // ----- Plan sections -----
        "decisions" => rsx! {
            circle { cx: "22", cy: "26", r: "18", fill: "#1A73E8" }
            circle { cx: "22", cy: "26", r: "12.5", fill: "#fff" }
            circle { cx: "22", cy: "26", r: "7", fill: "#1A73E8" }
            circle { cx: "22", cy: "26", r: "2.6", fill: "#fff" }
            path { d: "M22 26 39 9", stroke: "#EA4335", stroke_width: "3.2", stroke_linecap: "round" }
            path { d: "M35 6.5h6.5V13", stroke: "#EA4335", stroke_width: "3.2", fill: "none", stroke_linecap: "round", stroke_linejoin: "round" }
        },
        "actions" => rsx! {
            rect { x: "5", y: "5", width: "38", height: "38", rx: "11", fill: "#1E8E3E" }
            path { d: "M14.5 24.5l6.5 6.5 13-14", stroke: "#fff", stroke_width: "4.6", fill: "none", stroke_linecap: "round", stroke_linejoin: "round" }
        },
        "dependencies" => rsx! {
            g { transform: "rotate(-40 24 24)",
                rect { x: "3", y: "16.5", width: "24", height: "15", rx: "7.5", stroke: "#F9AB00", stroke_width: "4.6", fill: "none" }
                rect { x: "21", y: "16.5", width: "24", height: "15", rx: "7.5", stroke: "#E37400", stroke_width: "4.6", fill: "none" }
            }
        },
        "questions" => rsx! {
            path { d: "M6 12a6 6 0 0 1 6-6h24a6 6 0 0 1 6 6v15a6 6 0 0 1-6 6H20l-8.5 7.5V33A6 6 0 0 1 6 27z", fill: "#EA4335" }
            path { d: "M19.5 15.5a4.5 4.5 0 1 1 6.6 4c-1.6.9-2.1 1.8-2.1 3.3", stroke: "#fff", stroke_width: "3.2", fill: "none", stroke_linecap: "round" }
            circle { cx: "24", cy: "28", r: "2", fill: "#fff" }
        },
        // ----- States and helpers -----
        "tools" => rsx! {
            circle { cx: "24", cy: "24", r: "20", fill: "#FCE8E6" }
            path { d: "M31 9.5a8.5 8.5 0 0 0-8 11.2L10.6 33.1a3.2 3.2 0 0 0 4.5 4.5l12.4-12.4A8.5 8.5 0 0 0 38.6 17l-5.4 2.2-3.4-3.4 2.2-5.4z", fill: "#E8710A" }
        },
        "moon" => rsx! {
            circle { cx: "24", cy: "24", r: "20", fill: "#E8EAF6" }
            path { d: "M29 11a13 13 0 1 0 9.6 19.6A11 11 0 0 1 29 11z", fill: "#7B61FF" }
            circle { cx: "14", cy: "14", r: "1.8", fill: "#FBBC04" }
            circle { cx: "36", cy: "16", r: "1.3", fill: "#FBBC04" }
            circle { cx: "34", cy: "36", r: "1.5", fill: "#FBBC04" }
        },
        "calendar" => rsx! {
            rect { x: "6", y: "9", width: "36", height: "33", rx: "6", fill: "#fff", stroke: "#DADCE0", stroke_width: "1.5" }
            path { d: "M6 15a6 6 0 0 1 6-6h24a6 6 0 0 1 6 6v4H6z", fill: "#1A73E8" }
            path { d: "M16 6v6M32 6v6", stroke: "#174EA6", stroke_width: "3", stroke_linecap: "round" }
            rect { x: "12", y: "24", width: "6", height: "5", rx: "1.5", fill: "#EA4335" }
            rect { x: "21", y: "24", width: "6", height: "5", rx: "1.5", fill: "#FBBC04" }
            rect { x: "30", y: "24", width: "6", height: "5", rx: "1.5", fill: "#34A853" }
            rect { x: "12", y: "32", width: "6", height: "5", rx: "1.5", fill: "#4285F4" }
            rect { x: "21", y: "32", width: "6", height: "5", rx: "1.5", fill: "#DADCE0" }
        },
        "search" => rsx! {
            circle { cx: "21", cy: "21", r: "12.5", fill: "#E8F0FE", stroke: "#1A73E8", stroke_width: "4.4" }
            path { d: "M14.5 18a7 7 0 0 1 5-5", stroke: "#fff", stroke_width: "3", fill: "none", stroke_linecap: "round" }
            path { d: "M30.5 30.5 41 41", stroke: "#1A73E8", stroke_width: "5.5", stroke_linecap: "round" }
        },
        "bulb" => rsx! {
            path { d: "M24 5a12.5 12.5 0 0 0-7.4 22.6V32h14.8v-4.4A12.5 12.5 0 0 0 24 5z", fill: "#FBBC04" }
            path { d: "M18.5 15a6.5 6.5 0 0 1 5.5-3.5", stroke: "#FFF7D6", stroke_width: "2.6", stroke_linecap: "round", fill: "none" }
            rect { x: "17.5", y: "34", width: "13", height: "4", rx: "2", fill: "#5F6368" }
            rect { x: "19.5", y: "39.5", width: "9", height: "3.5", rx: "1.75", fill: "#80868B" }
        },
        "door" => rsx! {
            rect { x: "11", y: "5", width: "26", height: "38", rx: "3.5", fill: "#1A73E8" }
            path { d: "M15 9h18v34H15z", fill: "#AECBFA" }
            path { d: "M15 9l13 4v30l-13-0z", fill: "#4285F4" }
            circle { cx: "25", cy: "27", r: "1.8", fill: "#FBBC04" }
        },
        "key" => rsx! {
            circle { cx: "16", cy: "24", r: "11", fill: "#FBBC04" }
            circle { cx: "13", cy: "24", r: "3.6", fill: "#FEF7E0" }
            path { d: "M25 21h18a1.5 1.5 0 0 1 1.5 1.5v3A1.5 1.5 0 0 1 43 27h-2v4h-5v-4h-3v3h-5v-3h-3z", fill: "#F9AB00" }
        },
        "sparkle" => rsx! {
            path { d: "M20 4c1.2 9.6 4.4 12.8 14 14-9.6 1.2-12.8 4.4-14 14-1.2-9.6-4.4-12.8-14-14 9.6-1.2 12.8-4.4 14-14z", fill: "#4285F4" }
            path { d: "M36 26c.6 4.8 2.2 6.4 7 7-4.8.6-6.4 2.2-7 7-.6-4.8-2.2-6.4-7-7 4.8-.6 6.4-2.2 7-7z", fill: "#FBBC04" }
            circle { cx: "38", cy: "10", r: "3", fill: "#EA4335" }
            circle { cx: "10", cy: "38", r: "2.5", fill: "#34A853" }
        },
        // Briefroom's mascot.
        _ => rsx! {
            path { d: "M24 3.5v6", stroke: "#5F6368", stroke_width: "2.4", stroke_linecap: "round" }
            circle { class: "antenna", cx: "24", cy: "4", r: "3.2", fill: "#FBBC04" }
            rect { x: "2", y: "20", width: "5", height: "11", rx: "2.5", fill: "#EA4335" }
            rect { x: "41", y: "20", width: "5", height: "11", rx: "2.5", fill: "#34A853" }
            rect { x: "6", y: "10", width: "36", height: "31", rx: "12.5", fill: "#4285F4" }
            path { d: "M10 16a9 9 0 0 1 6-4", stroke: "#8AB4F8", stroke_width: "2.4", stroke_linecap: "round", fill: "none" }
            rect { x: "11", y: "17", width: "26", height: "15", rx: "7.5", fill: "#0B1F44" }
            g { class: "eyes",
                circle { cx: "19", cy: "24.5", r: "3.1", fill: "#8AB4F8" }
                circle { cx: "29", cy: "24.5", r: "3.1", fill: "#8AB4F8" }
                circle { cx: "20", cy: "23.4", r: "1", fill: "#fff" }
                circle { cx: "30", cy: "23.4", r: "1", fill: "#fff" }
            }
            circle { cx: "11", cy: "35", r: "2.2", fill: "#F28B82", opacity: ".8" }
            circle { cx: "37", cy: "35", r: "2.2", fill: "#F28B82", opacity: ".8" }
            path { d: "M20.5 36.5q3.5 2.5 7 0", stroke: "#0B1F44", stroke_width: "2", fill: "none", stroke_linecap: "round" }
        },
    };
    rsx! {
        svg { class: "art art-{name} {class}", view_box: "0 0 48 48", width: "48", height: "48", "aria-hidden": "true", {drawing} }
    }
}
