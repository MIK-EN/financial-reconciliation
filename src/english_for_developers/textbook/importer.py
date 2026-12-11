"""Convert the supplied Speakout Anki exports into safe, versioned study data."""

import argparse
import csv
import json
import re
from html.parser import HTMLParser
from pathlib import Path
from typing import TypedDict

FILE_NAME = re.compile(r"Speakout B1 Unit (\d+)\.(\d+)\.txt$")


class CardData(TypedDict):
    id: str
    prompt: str
    answer: str


class LessonData(TypedDict):
    id: str
    unit: int
    cards: list[CardData]


class CatalogData(TypedDict):
    version: str
    lessons: list[LessonData]


class PlainText(HTMLParser):
    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.parts: list[str] = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        if tag == "br":
            self.parts.append("\n")

    def handle_data(self, data: str) -> None:
        self.parts.append(data)

    def text(self) -> str:
        return "\n".join(
            " ".join(line.split()) for line in "".join(self.parts).splitlines() if line.strip()
        )


def plain_text(value: str) -> str:
    parser = PlainText()
    parser.feed(value)
    parser.close()
    return parser.text()


def _file_order(path: Path) -> tuple[int, int]:
    match = FILE_NAME.fullmatch(path.name)
    return (int(match[1]), int(match[2])) if match else (999, 999)


def import_directory(source: Path) -> CatalogData:
    lessons: list[LessonData] = []
    files = sorted(
        source.glob("Speakout B1 Unit *.txt"),
        key=_file_order,
    )
    for path in files:
        match = FILE_NAME.fullmatch(path.name)
        if match is None:
            raise ValueError(f"Unexpected filename: {path.name}")
        lesson_id = f"{int(match[1])}.{int(match[2])}"
        cards: list[CardData] = []
        with path.open(encoding="utf-8-sig", newline="") as handle:
            for row in csv.reader(handle, delimiter="\t"):
                if not row or row[0].startswith("#"):
                    continue
                if len(row) != 3 or row[2].strip():
                    raise ValueError(f"Invalid Anki record in {path.name}, card {len(cards) + 1}")
                if "<b>" not in row[1].lower():
                    raise ValueError(f"Missing answer in {path.name}, card {len(cards) + 1}")
                prompt, answer = plain_text(row[0]), plain_text(row[1])
                if not prompt or not answer or prompt == answer:
                    raise ValueError(f"Invalid card in {path.name}, card {len(cards) + 1}")
                cards.append(
                    {"id": f"{lesson_id}-{len(cards) + 1:03}", "prompt": prompt, "answer": answer}
                )
        if not cards:
            raise ValueError(f"Empty lesson: {path.name}")
        lessons.append({"id": lesson_id, "unit": int(match[1]), "cards": cards})
    if not lessons:
        raise ValueError("No Speakout B1 lessons found")
    return {"version": "speakout-b1-v1", "lessons": lessons}


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("source", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    catalog = import_directory(args.source)
    args.output.write_text(
        json.dumps(catalog, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )
    print(f"Imported {len(catalog['lessons'])} lessons")


if __name__ == "__main__":
    main()
