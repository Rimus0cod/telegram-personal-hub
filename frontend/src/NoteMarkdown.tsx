import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import rehypeSanitize from 'rehype-sanitize';

function prepareNoteMarkdown(source:string){
 const lines=source.replace(/\r\n?/g,'\n').split('\n');
 const isPipeRow=(line:string)=>line.includes('|')&&line.split('|').length>=3;
 for(let i=0;i<lines.length;){
  if(!isPipeRow(lines[i])||/^\s*\|?\s*:?-{3,}/.test(lines[i])){i++;continue}
  let end=i;while(end<lines.length&&isPipeRow(lines[end]))end++;
  if(end-i>=2&&!/^\s*\|?\s*:?-{3,}/.test(lines[i+1])){
   const columns=lines[i].split('|').length-1;
   lines.splice(i+1,0,Array(columns+1).fill('---').join(' | '));
   end++;
  }
  i=end;
 }
 return lines.join('\n');
}

export default function NoteMarkdown({content, reader = false}: {content: string, reader?: boolean}) {
  return (
    <ReactMarkdown
      remarkPlugins={[remarkGfm]}
      rehypePlugins={[rehypeSanitize]}
      components={reader ? {
        a: ({node, ...props}) => <a {...props} target="_blank" rel="noopener noreferrer" />,
      } : undefined}
    >
      {prepareNoteMarkdown(content)}
    </ReactMarkdown>
  );
}
