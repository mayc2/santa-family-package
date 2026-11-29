# Embedded PDF font

Noto Sans Regular is embedded in the renderer as an unchanged, base64-encoded TrueType font. The static module keeps rendering independent of filesystem APIs, network font retrieval, and bundler-specific binary loaders.

- Upstream: [Noto Sans Regular](https://github.com/notofonts/noto-fonts/blob/main/hinted/ttf/NotoSans/NotoSans-Regular.ttf)
- Original size: 569,208 bytes
- SHA-256: `b85c38ecea8a7cfb39c24e395a4007474fa5a4fc864f6ee33309eb4948d232d5`
- Font terms and copyright: [SIL Open Font License 1.1](OFL.txt)

The font notice applies only to the third-party font. It does not grant a license to the application or other project files.

The renderer inspects the actual embedded character set and refuses unsupported characters rather than silently substituting a missing glyph. This font is not a universal fallback for every writing system. Changes to the font require a new source/hash record, glyph and maximum-length tests, and rendered PDF inspection.
