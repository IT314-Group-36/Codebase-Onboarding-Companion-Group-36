import { memo } from 'react';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import rehypeHighlight from 'rehype-highlight';
import './AnswerMarkdown.css';

const remarkPlugins = [remarkGfm];
const rehypePlugins = [rehypeHighlight];
const components = {
  pre: ({ children }) => <pre tabIndex={0} aria-label="Code block">{children}</pre>,
  img: ({ alt }) => alt || null,
};

export default memo(function AnswerMarkdown({ text }) {
  return (
    <div className="cv-answer-markdown">
      <Markdown skipHtml remarkPlugins={remarkPlugins} rehypePlugins={rehypePlugins} components={components}>
        {text}
      </Markdown>
    </div>
  );
});
