import type { HomeText } from './types';

export const ko: HomeText = {
  title: 'Agent Office: AI 에이전트 팀을 위한 픽셀 오피스',
  description:
    'AI 에이전트 팀이 일하는 모습을 2D 픽셀 오피스로 보여주는 데스크톱 앱입니다. 내 컴퓨터에서만 동작합니다.',
  menu: { features: '기능', characters: '캐릭터', claudeCode: 'Claude Code', faq: '질문', start: '실행해 보기' },
  footer: {
    project: '프로젝트',
    repository: 'GitHub 저장소',
    manual: '사용 설명서 (영어)',
    issues: '문제 알리기',
    license: 'MIT 라이선스',
    note: 'Anthropic이나 GitHub의 공식 제품이 아닙니다. 홈페이지 템플릿:',
  },
  hero: {
    title: 'AI 에이전트 팀이 출근하는 픽셀 오피스',
    subtitle:
      '에이전트마다 캐릭터와 책상이 생기고, 실제 작업에 맞춰 코드를 치고, 자료를 읽고, 동료를 찾아갑니다. 누가 무엇을 하는지 한눈에 보이는 데스크톱 앱입니다.',
    repository: 'GitHub에서 보기',
    video: '클로드 모드의 캐릭터 다섯 명이 여러 방을 오가며 일하는 앱 화면',
    caption: '실제 앱 화면입니다. 예시 팀과 모의 활동으로 촬영했습니다.',
  },
  features: {
    title: '오피스에서 일어나는 일은 장식이 아닙니다',
    subtitle: '캐릭터의 움직임은 에이전트가 보낸 이벤트에서 나옵니다.',
    items: [
      {
        title: '역할에 맞는 방과 책상',
        description: '팀을 불러오면 개발, 리서치, 리뷰, QA 방이 자동으로 만들어집니다. 가구와 벽은 직접 바꿀 수 있습니다.',
      },
      {
        title: '협업이 선으로 보입니다',
        description: '작업을 맡기거나 메시지를 주고받으면 캐릭터 사이에 선이 이어집니다.',
      },
      {
        title: '승인이 필요하면 느낌표',
        description: 'Claude Code가 허락을 기다리면 머리 위에 표시가 뜹니다. 눌러서 승인하거나 거절합니다.',
      },
      {
        title: '작업량 막대',
        description: '진행 중인 작업과 도구 사용량으로 누가 바쁜지 보여줍니다. 모르는 값은 모른다고 표시합니다.',
      },
      {
        title: '프로젝트마다 한 층씩',
        description: '프로젝트를 추가하면 층이 하나 늘어납니다. 엘리베이터로 오가며 살펴보세요.',
      },
      {
        title: '지난 일 다시 보기',
        description: '저장된 이벤트를 재생하고, 하루가 끝나면 커밋과 비용을 정리한 브리핑을 받습니다.',
      },
    ],
  },
  characters: {
    title: '우리 팀은 누구로 채울까요?',
    subtitle: '컨셉을 고르면 모든 캐릭터가 한꺼번에 옷을 갈아입습니다.',
    items: [
      {
        title: '클로드 모드',
        description: '헤드폰, 안경, 비니, 왕관. 색과 소품이 조금씩 다른 클로드 여덟입니다.',
        imageAlt: '클로드 모드로 바꾼 오피스와 팀 목록',
      },
      {
        title: '클래식',
        description: '기본 직원 여덟 명. 인물 사진에서 머리와 옷 색을 읽어 닮은 캐릭터를 만들 수도 있습니다.',
        imageAlt: '클래식 캐릭터가 일하는 오피스와 팀 목록',
      },
      {
        title: '내 그림으로 만들기',
        description:
          '그림을 올리면 캐릭터를 하나씩 찾아 도트로 다시 그립니다. 옆모습과 뒷모습, 걷는 동작까지 만들어 줍니다.',
        imageAlt: '그림 한 장에서 캐릭터 세 명을 만드는 화면',
      },
      {
        title: '만든 컨셉으로 근무',
        description: '저장하면 바로 출근합니다. 에이전트마다 어떤 캐릭터를 쓸지 고를 수 있습니다.',
        imageAlt: '그림으로 만든 캐릭터들이 일하는 오피스',
      },
    ],
  },
  claudeCode: {
    title: '터미널 없이 Claude Code에게 일을 맡기세요',
    subtitle: '내 컴퓨터에 설치된 Claude Code와 로그인된 계정을 그대로 씁니다.',
    items: [
      {
        title: '캐릭터를 누르고 작업 폴더를 고릅니다',
        description: '파일을 고치기 전에 매번 물어보게 할 수도 있고, 바로 고치게 할 수도 있습니다.',
      },
      {
        title: 'Start Claude Code를 누릅니다',
        description: '캐릭터가 걸어 들어와 자리에 앉습니다. 할 일은 채팅으로 보냅니다.',
      },
      {
        title: '쉬게 하려면 소파로 끌어다 놓습니다',
        description: 'Claude Code 프로세스가 실제로 멈춥니다. 책상으로 돌려보내면 이어서 일합니다.',
      },
    ],
  },
  numbers: {
    title: '하루치 일을 숫자로도 봅니다',
    imageAlt: '에이전트별 통계가 열린 오피스 화면',
    items: [
      { title: '에이전트별 기록', description: '처리한 작업, 실패한 도구 호출, 수정한 파일 수를 셉니다.' },
      { title: '예산 알림', description: '하루 예산을 정해 두면 커피 머신이 사용량을 알려줍니다.' },
      { title: 'GitHub 메일함', description: '이슈와 PR을 받아 캐릭터에게 끌어다 놓으면 일이 배정됩니다.' },
    ],
  },
  start: {
    title: '지금 실행해 보기',
    subtitle: 'Node.js 22.13 이상과 Git이 필요합니다. 설치 파일은 아직 없어서 소스에서 실행합니다.',
    copy: '복사',
    copied: '복사됨',
    items: [
      {
        title: '팀 불러오기',
        description: 'Team 탭에서 <b>Sample team</b>을 누르면 다섯 명이 들어옵니다.',
      },
      {
        title: '움직여 보기',
        description: 'Setup 탭의 <b>Start mock activity</b>로 연결 없이 구경할 수 있습니다.',
      },
      {
        title: '진짜 일 연결하기',
        description: 'Claude Code, VS Code 확장, MCP, HTTP API 중에서 고릅니다.',
      },
    ],
  },
  faq: {
    title: '자주 묻는 질문',
    items: [
      {
        title: '내 코드나 대화가 외부로 나가나요?',
        description:
          '앱은 기록을 내 컴퓨터에만 저장합니다. 날씨를 켜면 입력한 지역 이름만 Open-Meteo로 보냅니다. Claude Code는 평소처럼 자신의 서비스와 통신하고, GitHub 메일함은 설치된 GitHub CLI를 씁니다.',
      },
      {
        title: 'Claude Code가 꼭 있어야 하나요?',
        description:
          '아니요. 모의 활동만으로 둘러볼 수 있고, 다른 에이전트는 MCP 도구나 로컬 HTTP API로 이벤트를 보내면 됩니다.',
      },
      {
        title: '어떤 운영체제에서 되나요?',
        description: 'Electron 앱이며 Windows에서 개발하고 테스트했습니다. macOS와 Linux에서는 아직 확인하지 못했습니다.',
      },
      {
        title: '올린 그림은 어디로 가나요?',
        description:
          '앱 창 안에서만 읽고, 업로드하거나 저장하지 않습니다. 만들어진 작은 도트 캐릭터만 남습니다. 사용할 권리가 있는 그림을 써 주세요.',
      },
      {
        title: '한국어로 쓸 수 있나요?',
        description: '앱 메뉴는 영어입니다. 에이전트 이름과 역할, 할 일은 한국어로 써도 되고, 역할에 맞는 방도 찾아줍니다.',
      },
      {
        title: '코드를 가져다 써도 되나요?',
        description: '네. MIT 라이선스 오픈소스라서 개인용과 상업용 모두 자유롭게 쓰고 고칠 수 있습니다.',
      },
    ],
  },
};
